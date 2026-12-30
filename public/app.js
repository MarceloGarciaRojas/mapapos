    const STORAGE_KEY = "pos_floorplan_state_v2";
    const DB_NAME = "mapapos_local_db";
    const DB_VERSION = 1;
    const DB_STORE = "app_state";
    const DB_STATE_KEY = "current_state";

    // Config íconos POS
    const POS_ICON_CFG_KEY = "pos_icon_config_v1";
    const DEFAULT_POS_ICON_CFG = {
      midField: "perfil",
      iconSize: "md",
      fontSize: "md"
    };

    function loadPosIconConfig() {
      try {
        const raw = localStorage.getItem(POS_ICON_CFG_KEY);
        const cfg = raw ? JSON.parse(raw) : { ...DEFAULT_POS_ICON_CFG };
        if (!cfg || typeof cfg !== "object") return { ...DEFAULT_POS_ICON_CFG };
        if (!["brand","number","tipo","perfil","factura"].includes(cfg.midField)) cfg.midField = DEFAULT_POS_ICON_CFG.midField;
        if (!["sm","md","lg"].includes(cfg.iconSize)) cfg.iconSize = DEFAULT_POS_ICON_CFG.iconSize;
        if (!["sm","md","lg"].includes(cfg.fontSize)) cfg.fontSize = DEFAULT_POS_ICON_CFG.fontSize;
        return cfg;
      } catch {
        return { ...DEFAULT_POS_ICON_CFG };
      }
    }

    let posIconCfg = {...DEFAULT_POS_ICON_CFG};

    // ✅ Normalizador de estado POS (compatibilidad con versiones anteriores)
    function normalizePosEstado(pos) {
      const raw = (pos.estado || "").toString().trim().toUpperCase();

      // ya en formato nuevo
      if (raw === "HABILITADO" || raw === "DESHABILITADO" || raw === "ESTACIONAL") return raw;

      // formato antiguo: PERMANENTE/ESTACIONAL
      if (raw === "PERMANENTE") return "HABILITADO";
      if (raw === "ESTACIONAL") return "ESTACIONAL";

      // campo antiguo: habilitado boolean
      if (typeof pos.habilitado === "boolean") return pos.habilitado ? "HABILITADO" : "DESHABILITADO";

      // fallback
      return "HABILITADO";
    }

    function defaultState() {
      return {
        activeFloorId: "floor-1",
        floors: [
          { id: "floor-1", name: "Piso 1", background: null, posList: [], elementList: [] },
          { id: "floor-2", name: "Piso 2", background: null, posList: [], elementList: [] }
        ]
      };
    }

    let state;
    let editingPosId = null;
    let editingElementId = null;

    let filters = { brand: "ALL", tipo: "ALL", perfil: "ALL", estado: "ALL", factura: "ALL" };
    let elementFilters = { type: "ALL", estado: "ALL" };

    let currentTooltip = null;
    let tooltipPinned = false;
    let tooltipPinnedIcon = null;
    let activeDrag = null;

    let highlightTimeout = null;

    function openStateDb() {
      return new Promise((resolve, reject) => {
        if (!("indexedDB" in window)) {
          reject(new Error("IndexedDB no disponible"));
          return;
        }

        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(DB_STORE)) {
            db.createObjectStore(DB_STORE);
          }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("No se pudo abrir IndexedDB"));
      });
    }

    async function readStateFromIndexedDb() {
      const db = await openStateDb();
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction(DB_STORE, "readonly");
          const store = tx.objectStore(DB_STORE);
          const request = store.get(DB_STATE_KEY);

          request.onsuccess = () => resolve(request.result || null);
          request.onerror = () => reject(request.error || new Error("No se pudo leer el estado"));
        });
      } finally {
        db.close();
      }
    }

    function normalizeLoadedState(loadedState) {
      if (!loadedState || typeof loadedState !== "object" || !Array.isArray(loadedState.floors)) {
        return defaultState();
      }

      loadedState.floors.forEach(f => {
        if (!f.posList) f.posList = [];
        if (!f.elementList) f.elementList = [];

        f.posList.forEach(p => {
          if (!p.perfil) p.perfil = "Cajero";
          p.estado = normalizePosEstado(p);
        });

        f.elementList.forEach(el => {
          if (typeof el.enabled !== "boolean") {
            if (typeof el.habilitado === "boolean") el.enabled = !!el.habilitado;
            else el.enabled = true;
          }
        });
      });

      if (!loadedState.activeFloorId || !loadedState.floors.some(f => f.id === loadedState.activeFloorId)) {
        loadedState.activeFloorId = loadedState.floors[0]?.id || "floor-1";
      }

      return loadedState;
    }

    function uuid() {
      return crypto.randomUUID();
    }

    function getActiveFloor() {
      return state.floors.find(f => f.id === state.activeFloorId);
    }

    function posPassesFilters(pos) {
      if (filters.brand !== "ALL" && pos.brand !== filters.brand) return false;
      if (filters.tipo !== "ALL" && pos.tipo !== filters.tipo) return false;
      if (filters.perfil !== "ALL" && pos.perfil !== filters.perfil) return false;

      const estado = normalizePosEstado(pos);
      if (filters.estado !== "ALL" && estado !== filters.estado) return false;

      if (filters.factura === "YES" && !pos.factura) return false;
      if (filters.factura === "NO" && pos.factura) return false;
      return true;
    }

    function elementPassesFilters(el) {
      const typeKey = (el.type || "").toString().toUpperCase();
      if (elementFilters.type !== "ALL") {
        if (elementFilters.type === "CP" && typeKey !== "CP") return false;
        if (elementFilters.type === "KIOSCO" && typeKey !== "KIOSCO") return false;
        if (elementFilters.type === "CAV" && typeKey !== "CAV") return false;
        if (elementFilters.type === "MEF" && typeKey !== "MEF") return false;
        if (elementFilters.type === "PR" && typeKey !== "PR") return false;
      }
      if (elementFilters.estado === "ENABLED" && !el.enabled) return false;
      if (elementFilters.estado === "DISABLED" && el.enabled) return false;
      return true;
    }

    // DOM refs
    const mapInnerEl = document.getElementById("mapInner");
    const floorInfoTextEl = document.getElementById("floorInfoText");
    const currentFloorLabelEl = document.getElementById("currentFloorLabel");
    const floorTabsEl = document.getElementById("floorTabs");
    const bgUploaderEl = document.getElementById("bgUploader");
    const btnUploadBgEl = document.getElementById("btnUploadBg");
    const btnAddFloorEl = document.getElementById("btnAddFloor");
    const btnDeleteFloorEl = document.getElementById("btnDeleteFloor");
    const btnEditFloorEl = document.getElementById("btnEditFloor");
    const btnExportStateEl = document.getElementById("btnExportState");
    const statHabilitadoEl = document.querySelector("#stat-habilitado strong");

    const statDeshabilitadoEl = document.querySelector("#stat-deshabilitado strong");
    const statEstacionalEl = document.querySelector("#stat-estacional strong");

    const sumPosCposEl = document.getElementById("sum-pos-cpos");
    const sumPosScoEl = document.getElementById("sum-pos-sco");
    const sumPosPosmEl = document.getElementById("sum-pos-posm");
    const sumPosPosoutEl = document.getElementById("sum-pos-posout");
    const sumPosFacturaEl = document.getElementById("sum-pos-factura");
    const sumPosPerfilCajeroEl = document.getElementById("sum-pos-perfil-cajero");
    const sumPosPerfilVendedorEl = document.getElementById("sum-pos-perfil-vendedor");
    const sumPosPerfilRedEl = document.getElementById("sum-pos-perfil-red");
    const sumElCpEl = document.getElementById("sum-el-cp");
    const sumElKioscoEl = document.getElementById("sum-el-kiosco");
    const sumElCavEl = document.getElementById("sum-el-cav");
    const sumElMefEl = document.getElementById("sum-el-mef");
    const sumElPrEl = document.getElementById("sum-el-pr");

    const summaryPanelEl = document.getElementById("summaryPanel");
    const detailTableBackdropEl = document.getElementById("detailTableBackdrop");
    const detailTableContentEl = document.getElementById("detailTableContent");
    const btnCloseDetailTableEl = document.getElementById("btnCloseDetailTable");

    const modalBackdrop = document.getElementById("modalBackdrop");
    const btnOpenModal = document.getElementById("btnOpenModal");
    const btnCloseModal = document.getElementById("btnCloseModal");
    const btnCancelPos = document.getElementById("btnCancelPos");
    const btnCreatePos = document.getElementById("btnCreatePos");
    const modalTitleEl = document.getElementById("modalTitle");
    const brandSelectEl = document.getElementById("brandSelect");
    const numberInputEl = document.getElementById("numberInput");
    const tipoSelectEl = document.getElementById("tipoSelect");
    const perfilSelectEl = document.getElementById("perfilSelect");
    const estadoSelectEl = document.getElementById("estadoSelect");
    const facturaCheckEl = document.getElementById("facturaCheck");

    const elementModalBackdrop = document.getElementById("elementModalBackdrop");
    const btnOpenElementModal = document.getElementById("btnOpenElementModal");
    const btnCloseElementModal = document.getElementById("btnCloseElementModal");
    const btnCancelElement = document.getElementById("btnCancelElement");
    const btnCreateElement = document.getElementById("btnCreateElement");
    const elementModalTitleEl = document.getElementById("elementModalTitle");
    const elementTypeSelectEl = document.getElementById("elementTypeSelect");
    const elementEnabledCheckEl = document.getElementById("elementEnabledCheck");

    const filterPanelEl = document.getElementById("filterPanel");
    const filterBrandEl = document.getElementById("filterBrand");
    const filterTipoEl = document.getElementById("filterTipo");
    const filterPerfilEl = document.getElementById("filterPerfil");
    const filterEstadoEl = document.getElementById("filterEstado");
    const filterFacturaEl = document.getElementById("filterFactura");
    const btnFilterEl = document.getElementById("btnFilter");
    const btnApplyFilterEl = document.getElementById("btnApplyFilter");
    const btnClearFilterEl = document.getElementById("btnClearFilter");

    const elementFilterPanelEl = document.getElementById("elementFilterPanel");
    const elementFilterTypeEl = document.getElementById("elementFilterType");
    const elementFilterEstadoEl = document.getElementById("elementFilterEstado");
    const btnElementFilterEl = document.getElementById("btnElementFilter");
    const btnApplyElementFilterEl = document.getElementById("btnApplyElementFilter");
    const btnClearElementFilterEl = document.getElementById("btnClearElementFilter");

    const btnPosSearchEl = document.getElementById("btnPosSearch");
    const searchPanelEl = document.getElementById("searchPanel");
    const posSearchInputEl = document.getElementById("posSearchInput");
    const btnPosSearchGoEl = document.getElementById("btnPosSearchGo");

    const btnPosConfigEl = document.getElementById("btnPosConfig");
    const configPanelEl = document.getElementById("configPanel");
    const cfgPosMidFieldEl = document.getElementById("cfgPosMidField");
    const cfgPosIconSizeEl = document.getElementById("cfgPosIconSize");
    const cfgPosFontSizeEl = document.getElementById("cfgPosFontSize");
    const btnCfgResetEl = document.getElementById("btnCfgReset");
    const btnCfgApplyEl = document.getElementById("btnCfgApply");

    function syncConfigUIFromState() {
      cfgPosMidFieldEl.value = posIconCfg.midField;
      cfgPosIconSizeEl.value = posIconCfg.iconSize;
      cfgPosFontSizeEl.value = posIconCfg.fontSize;
    }

    function renderFloorTabs() {
      floorTabsEl.innerHTML = "";
      state.floors.forEach(floor => {
        const tab = document.createElement("button");
        tab.className = "floor-tab" + (floor.id === state.activeFloorId ? " active" : "");
        tab.dataset.floorId = floor.id;
        tab.textContent = floor.name;

        tab.addEventListener("click", () => {
          state.activeFloorId = floor.id;
          renderFloorTabs();
          renderMap();
        });

        floorTabsEl.appendChild(tab);
      });
    }

    function renderMap() {
      const floor = getActiveFloor();
      if (!floor) return;

      currentFloorLabelEl.textContent = floor.name;

      const total = floor.posList.length;
      const visibleList = floor.posList.filter(posPassesFilters);
      const visible = visibleList.length;

      if (total === 0) floorInfoTextEl.textContent = "Sin POS en este piso.";
      else if (visible === total) floorInfoTextEl.textContent = `POS en este piso: ${total}`;
      else floorInfoTextEl.textContent = `Mostrando ${visible} de ${total} POS (filtrados)`;

      mapInnerEl.innerHTML = "";
      mapInnerEl.classList.remove("placeholder");

      if (!floor.background) {
        mapInnerEl.classList.add("placeholder");
        mapInnerEl.innerHTML = "<span>Sube el plano del piso para comenzar.</span>";
      } else {
        const img = document.createElement("img");
        img.src = floor.background;
        mapInnerEl.appendChild(img);
      }

      visibleList.forEach(pos => renderPosIcon(pos));

      const elementList = floor.elementList || [];
      elementList.filter(elementPassesFilters).forEach(el => renderElementIcon(el));

      updateStats();
    }

    function getPosMidValue(pos) {
      switch (posIconCfg.midField) {
        case "brand": return pos.brand || "";
        case "number": return String(pos.number ?? "");
        case "tipo": return pos.tipo || "";
        case "perfil": return pos.perfil || "Cajero";
        case "factura": return pos.factura ? "F" : "";
        default: return pos.perfil || "Cajero";
      }
    }

    function estadoToClass(estado) {
      if (estado === "DESHABILITADO") return "deshabilitado";
      if (estado === "ESTACIONAL") return "estacional";
      return "habilitado";
    }

    function estadoToLabel(estado) {
      if (estado === "DESHABILITADO") return "Deshabilitado";
      if (estado === "ESTACIONAL") return "Estacional";
      return "Habilitado";
    }

    function renderPosIcon(pos) {
      const el = document.createElement("div");

      const estado = normalizePosEstado(pos);
      const estadoClass = estadoToClass(estado);

      const sizeClass = posIconCfg.iconSize === "sm" ? "size-sm" : posIconCfg.iconSize === "lg" ? "size-lg" : "size-md";
      const fontClass = posIconCfg.fontSize === "sm" ? "font-sm" : posIconCfg.fontSize === "lg" ? "font-lg" : "font-md";

      el.className = `pos-icon ${estadoClass} ${sizeClass} ${fontClass}`;
      el.dataset.posId = pos.id;

      el.style.left = (pos.xPct ?? 0.5) * 100 + "%";
      el.style.top = (pos.yPct ?? 0.5) * 100 + "%";

      const mid = getPosMidValue(pos);

      el.innerHTML = `
        <div class="pos-brand">${escapeHtml(pos.brand || "")}</div>
        <div class="pos-mid">${escapeHtml(mid)}</div>
        <div class="pos-footer">
          <span>${escapeHtml(pos.tipo || "")}</span>
          <span class="pos-status-dot ${estadoClass}"></span>
        </div>
      `;

      makeDraggable(el, pos, () => {
        tooltipPinned = true;
        tooltipPinnedIcon = el;
        showTooltip(el, pos);
      });

      mapInnerEl.appendChild(el);
    }

    function renderElementIcon(element) {
      const el = document.createElement("div");
      const typeKey = (element.type || "").toString().toUpperCase();
      const typeClass =
        typeKey === "CP" ? "type-cp" :
        typeKey === "KIOSCO" ? "type-kiosco" :
        typeKey === "CAV" ? "type-cav" :
        typeKey === "MEF" ? "type-mef" :
        typeKey === "PR" ? "type-pr" : "";

      el.className = "element-icon " + (element.enabled ? "enabled " : "disabled ") + typeClass;
      el.dataset.elementId = element.id;

      el.style.left = (element.xPct ?? 0.5) * 100 + "%";
      el.style.top = (element.yPct ?? 0.5) * 100 + "%";

      let label = "";
      if (typeKey === "CP") label = "CP";
      else if (typeKey === "KIOSCO") label = "K";
      else if (typeKey === "CAV") label = "CAV";
      else if (typeKey === "MEF") label = "MEF";
      else if (typeKey === "PR") label = "PR";
      el.textContent = label;

      makeDraggable(el, element, () => {
        tooltipPinned = true;
        tooltipPinnedIcon = el;
        showElementTooltip(el, element);
      });

      mapInnerEl.appendChild(el);
    }

    function makeDraggable(el, obj, onQuickClick) {
      const MAX_CLICK_MS = 1000;
      const MOVE_TOLERANCE_PX = 5;

      function onPointerDown(e) {
        if (e.target.closest(".pos-tooltip") || e.target.tagName === "BUTTON") return;

        const rect = mapInnerEl.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const offsetX = e.clientX - elRect.left;
        const offsetY = e.clientY - elRect.top;

        activeDrag = {
          rect, obj, offsetX, offsetY, el,
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startedAt: performance.now(),
          moved: false
        };

        el.classList.add("dragging");
        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerUp);
        window.addEventListener("pointercancel", onPointerCancel);
      }

      function onPointerMove(e) {
        if (!activeDrag || activeDrag.el !== el) return;
        const drag = activeDrag;
        const { rect, obj, offsetX, offsetY } = drag;

        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > MOVE_TOLERANCE_PX) {
          drag.moved = true;
        }

        let x = e.clientX - rect.left - offsetX + el.offsetWidth / 2;
        let y = e.clientY - rect.top - offsetY + el.offsetHeight / 2;

        x = Math.max(0, Math.min(x, rect.width));
        y = Math.max(0, Math.min(y, rect.height));

        const xPct = x / rect.width;
        const yPct = y / rect.height;

        obj.xPct = xPct;
        obj.yPct = yPct;

        el.style.left = xPct * 100 + "%";
        el.style.top = yPct * 100 + "%";
      }

      function finishPointerInteraction(cancelled = false) {
        if (!activeDrag || activeDrag.el !== el) return;
        const drag = activeDrag;
        const duration = performance.now() - drag.startedAt;
        activeDrag = null;
        el.classList.remove("dragging");

        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerCancel);

        if (drag.moved) saveState();

        // Solo un clic corto y sin desplazamiento abre el menú contextual.
        // Mantener pulsado por más de 1 segundo o arrastrar nunca lo abre.
        if (!cancelled && !drag.moved && duration <= MAX_CLICK_MS && typeof onQuickClick === "function") {
          onQuickClick();
        }
      }

      function onPointerUp(e) {
        if (!activeDrag || activeDrag.el !== el) return;
        e.stopPropagation();
        finishPointerInteraction(false);
      }

      function onPointerCancel() {
        finishPointerInteraction(true);
      }

      el.addEventListener("pointerdown", onPointerDown);
      // Evita que el evento click sintético posterior al pointerup reabra tooltips.
      el.addEventListener("click", e => e.stopPropagation());
    }

    // ===== Mover POS / elementos entre pisos =====
    function closeCurrentTooltip() {
      if (currentTooltip && currentTooltip.parentElement) {
        currentTooltip.parentElement.removeChild(currentTooltip);
      }
      currentTooltip = null;
      tooltipPinned = false;
      tooltipPinnedIcon = null;
    }

    function chooseTargetFloor(currentFloorId, itemLabel) {
      const availableFloors = state.floors.filter(f => f.id !== currentFloorId);

      if (availableFloors.length === 0) {
        alert("No hay otro piso disponible para mover este elemento.");
        return null;
      }

      let message = `Mover ${itemLabel} a:\n`;
      availableFloors.forEach((floor, index) => {
        message += `${index + 1}. ${floor.name}\n`;
      });

      const input = prompt(message);
      if (input === null || input.trim() === "") return null;

      const selectedIndex = parseInt(input, 10) - 1;
      if (isNaN(selectedIndex) || selectedIndex < 0 || selectedIndex >= availableFloors.length) {
        alert("Selección no válida.");
        return null;
      }

      return availableFloors[selectedIndex];
    }

    function movePosToFloor(pos) {
      const sourceFloor = getActiveFloor();
      if (!sourceFloor) return;

      const targetFloor = chooseTargetFloor(sourceFloor.id, `POS ${pos.brand} ${pos.number}`);
      if (!targetFloor) return;

      const index = sourceFloor.posList.findIndex(p => p.id === pos.id);
      if (index === -1) return;

      const [movedPos] = sourceFloor.posList.splice(index, 1);
      if (!targetFloor.posList) targetFloor.posList = [];
      targetFloor.posList.push(movedPos);

      closeCurrentTooltip();
      state.activeFloorId = targetFloor.id;
      saveState();
      renderFloorTabs();
      renderMap();

      // Resalta brevemente el POS en el piso de destino para ubicarlo rápido.
      setTimeout(() => highlightPosById(movedPos.id), 50);
    }

    function moveElementToFloor(element, tipoLabel) {
      const sourceFloor = getActiveFloor();
      if (!sourceFloor) return;

      const targetFloor = chooseTargetFloor(sourceFloor.id, `elemento ${tipoLabel}`);
      if (!targetFloor) return;

      const index = sourceFloor.elementList.findIndex(x => x.id === element.id);
      if (index === -1) return;

      const [movedElement] = sourceFloor.elementList.splice(index, 1);
      if (!targetFloor.elementList) targetFloor.elementList = [];
      targetFloor.elementList.push(movedElement);

      closeCurrentTooltip();
      state.activeFloorId = targetFloor.id;
      saveState();
      renderFloorTabs();
      renderMap();
    }

    function showTooltip(el, pos) {
      if (currentTooltip && currentTooltip.parentElement) currentTooltip.parentElement.removeChild(currentTooltip);

      const estado = normalizePosEstado(pos);

      const tooltip = document.createElement("div");
      tooltip.className = "pos-tooltip";
      tooltip.innerHTML = `
        <h4>Detalle POS</h4>
        <div class="pos-tooltip-row"><span class="label">Marca</span><span>${escapeHtml(pos.brand)}</span></div>
        <div class="pos-tooltip-row"><span class="label">Número</span><span>${escapeHtml(pos.number)}</span></div>
        <div class="pos-tooltip-row"><span class="label">Tipo</span><span>${escapeHtml(pos.tipo)}</span></div>
        <div class="pos-tooltip-row"><span class="label">Perfil</span><span>${escapeHtml(pos.perfil)}</span></div>
        <div class="pos-tooltip-row"><span class="label">Estado</span><span>${estadoToLabel(estado)}</span></div>
        <div class="pos-tooltip-row"><span class="label">Factura</span><span>${pos.factura ? "Sí" : "No"}</span></div>
        <div class="pos-tooltip-actions">
          <button class="btn-mini" data-action="edit">Editar</button>
          <button class="btn-mini" data-action="move">Mover</button>
          <button class="btn-mini danger" data-action="delete">Eliminar</button>
        </div>
      `;

      tooltip.addEventListener("click", e => e.stopPropagation());
      mapInnerEl.appendChild(tooltip);
      currentTooltip = tooltip;

      const mapRect = mapInnerEl.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const centerX = elRect.left + elRect.width / 2;
      const centerY = elRect.top + elRect.height / 2;

      tooltip.style.left = (centerX - mapRect.left) + "px";
      tooltip.style.top = (centerY - mapRect.top) + "px";

      const tipRect = tooltip.getBoundingClientRect();
      if (tipRect.top < mapRect.top + 8) tooltip.style.transform = "translate(-50%, 8px)";
      else tooltip.style.transform = "translate(-50%, -100%)";

      const btnEdit = tooltip.querySelector('[data-action="edit"]');
      const btnMove = tooltip.querySelector('[data-action="move"]');
      const btnDelete = tooltip.querySelector('[data-action="delete"]');

      [btnEdit, btnMove, btnDelete].forEach(btn => {
        if (!btn) return;
        btn.addEventListener("pointerdown", ev => ev.stopPropagation());
        btn.addEventListener("click", ev => ev.stopPropagation());
      });

      btnEdit.addEventListener("click", e => {
        e.stopPropagation();
        if (currentTooltip && currentTooltip.parentElement) currentTooltip.parentElement.removeChild(currentTooltip);
        currentTooltip = null;
        tooltipPinned = false;
        tooltipPinnedIcon = null;
        openModal(pos);
      });

      btnMove.addEventListener("click", e => {
        e.stopPropagation();
        movePosToFloor(pos);
      });

      btnDelete.addEventListener("click", e => {
        e.stopPropagation();
        const floor = getActiveFloor();
        if (!floor) return;
        if (!confirm(`¿Eliminar POS ${pos.brand} ${pos.number}?`)) return;
        const index = floor.posList.findIndex(p => p.id === pos.id);
        if (index !== -1) {
          floor.posList.splice(index, 1);
          saveState();
          renderMap();
        }
      });
    }

    function showElementTooltip(el, element) {
      if (currentTooltip && currentTooltip.parentElement) currentTooltip.parentElement.removeChild(currentTooltip);

      const tooltip = document.createElement("div");
      tooltip.className = "pos-tooltip";

      const typeKey = (element.type || "").toString().toUpperCase();
      const tipoLabel =
        typeKey === "CP" ? "Consulta precio" :
        typeKey === "KIOSCO" ? "Kiosco" :
        typeKey === "CAV" ? "CAV" :
        typeKey === "MEF" ? "Módulo EEFF" :
        typeKey === "PR" ? "Punto de red" : typeKey;

      tooltip.innerHTML = `
        <h4>Detalle elemento</h4>
        <div class="pos-tooltip-row"><span class="label">Tipo</span><span>${escapeHtml(tipoLabel)}</span></div>
        <div class="pos-tooltip-row"><span class="label">Estado</span><span>${element.enabled ? "Habilitado" : "Deshabilitado"}</span></div>
        <div class="pos-tooltip-actions">
          <button class="btn-mini" data-action="edit">Editar</button>
          <button class="btn-mini" data-action="move">Mover</button>
          <button class="btn-mini danger" data-action="delete">Eliminar</button>
        </div>
      `;

      tooltip.addEventListener("click", e => e.stopPropagation());
      mapInnerEl.appendChild(tooltip);
      currentTooltip = tooltip;

      const mapRect = mapInnerEl.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const centerX = elRect.left + elRect.width / 2;
      const centerY = elRect.top + elRect.height / 2;

      tooltip.style.left = (centerX - mapRect.left) + "px";
      tooltip.style.top = (centerY - mapRect.top) + "px";

      const tipRect = tooltip.getBoundingClientRect();
      if (tipRect.top < mapRect.top + 8) tooltip.style.transform = "translate(-50%, 8px)";
      else tooltip.style.transform = "translate(-50%, -100%)";

      const btnEdit = tooltip.querySelector('[data-action="edit"]');
      const btnMove = tooltip.querySelector('[data-action="move"]');
      const btnDelete = tooltip.querySelector('[data-action="delete"]');

      [btnEdit, btnMove, btnDelete].forEach(btn => {
        if (!btn) return;
        btn.addEventListener("pointerdown", ev => ev.stopPropagation());
        btn.addEventListener("click", ev => ev.stopPropagation());
      });

      btnEdit.addEventListener("click", e => {
        e.stopPropagation();
        if (currentTooltip && currentTooltip.parentElement) currentTooltip.parentElement.removeChild(currentTooltip);
        currentTooltip = null;
        tooltipPinned = false;
        tooltipPinnedIcon = null;
        openElementModal(element);
      });

      btnMove.addEventListener("click", e => {
        e.stopPropagation();
        moveElementToFloor(element, tipoLabel);
      });

      btnDelete.addEventListener("click", e => {
        e.stopPropagation();
        const floor = getActiveFloor();
        if (!floor) return;
        if (!confirm(`¿Eliminar elemento ${tipoLabel}?`)) return;
        const index = floor.elementList.findIndex(x => x.id === element.id);
        if (index !== -1) {
          floor.elementList.splice(index, 1);
          saveState();
          renderMap();
        }
      });
    }

    btnUploadBgEl.addEventListener("click", () => bgUploaderEl.click());

    bgUploaderEl.addEventListener("change", e => {
      const file = e.target.files[0];
      if (!file) return;
      if (file.size > 27 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif|avif|bmp|svg\+xml)$/i.test(file.type)) {
        alert("Usa una imagen compatible de hasta 27 MB.");
        e.target.value = "";
        return;
      }
      const floor = getActiveFloor();
      const reader = new FileReader();
      reading = true;
      controls();
      btnUploadBgEl.disabled = true;
      reader.onload = ev => {
        if (!state.floors.includes(floor)) return;
        floor.background = ev.target.result;
        saveState();
        renderMap();
      };
      reader.onerror = () => syncStatus("No se pudo leer el plano.",true);
      reader.onloadend = () => { reading = false; controls(); };
      reader.readAsDataURL(file);
      e.target.value = "";
    });

    function openModal(pos) {
      if (pos) {
        editingPosId = pos.id;
        modalTitleEl.textContent = "Editar POS";
        brandSelectEl.value = pos.brand;
        numberInputEl.value = pos.number;
        tipoSelectEl.value = pos.tipo;
        perfilSelectEl.value = pos.perfil;
        estadoSelectEl.value = normalizePosEstado(pos);
        facturaCheckEl.checked = !!pos.factura;
        btnCreatePos.textContent = "Guardar cambios";
      } else {
        editingPosId = null;
        modalTitleEl.textContent = "Nuevo POS";
        resetPosForm();
        btnCreatePos.textContent = "Crear POS";
      }
      modalBackdrop.classList.add("show");
    }

    function closeModal() {
      modalBackdrop.classList.remove("show");
      resetPosForm();
      editingPosId = null;
      btnCreatePos.textContent = "Crear POS";
      modalTitleEl.textContent = "Nuevo POS";
    }

    function resetPosForm() {
      brandSelectEl.value = "NCR";
      numberInputEl.value = "";
      tipoSelectEl.value = "CPOS";
      perfilSelectEl.value = "Cajero";
      estadoSelectEl.value = "HABILITADO";
      facturaCheckEl.checked = false;
    }

    btnOpenModal.addEventListener("click", () => openModal(null));
    btnCloseModal.addEventListener("click", closeModal);
    btnCancelPos.addEventListener("click", closeModal);
    modalBackdrop.addEventListener("click", e => { if (e.target === modalBackdrop) closeModal(); });

    btnCreatePos.addEventListener("click", e => {
      e.preventDefault();
      const brand = brandSelectEl.value;
      const number = numberInputEl.value.trim();
      const tipo = tipoSelectEl.value;
      const perfil = perfilSelectEl.value;
      const estado = estadoSelectEl.value; // HABILITADO | DESHABILITADO | ESTACIONAL
      const factura = facturaCheckEl.checked;

      if (!number || isNaN(Number(number)) || Number(number) < 0) {
        alert("Ingresa un número válido para el POS (0 a 999).");
        return;
      }

      const floor = getActiveFloor();
      if (!floor) return;

      if (editingPosId) {
        const pos = floor.posList.find(p => p.id === editingPosId);
        if (!pos) return;
        pos.brand = brand;
        pos.number = String(Math.min(Number(number), 999));
        pos.tipo = tipo;
        pos.perfil = perfil;
        pos.estado = estado;
        pos.factura = factura;
      } else {
        const pos = {
          id: uuid(),
          brand,
          number: String(Math.min(Number(number), 999)),
          tipo,
          perfil,
          estado,
          factura,
          xPct: 0.5,
          yPct: 0.5
        };
        floor.posList.push(pos);
      }

      saveState();
      renderMap();
      closeModal();
    });

    function openElementModal(element) {
      if (element) {
        editingElementId = element.id;
        elementModalTitleEl.textContent = "Editar elemento";
        elementTypeSelectEl.value = (element.type || "CP").toString().toUpperCase();
        elementEnabledCheckEl.checked = !!element.enabled;
        btnCreateElement.textContent = "Guardar cambios";
      } else {
        editingElementId = null;
        elementModalTitleEl.textContent = "Nuevo elemento";
        elementTypeSelectEl.value = "CP";
        elementEnabledCheckEl.checked = true;
        btnCreateElement.textContent = "Crear elemento";
      }
      elementModalBackdrop.classList.add("show");
    }

    function closeElementModal() {
      elementModalBackdrop.classList.remove("show");
      editingElementId = null;
      elementTypeSelectEl.value = "CP";
      elementEnabledCheckEl.checked = true;
      btnCreateElement.textContent = "Crear elemento";
      elementModalTitleEl.textContent = "Nuevo elemento";
    }

    btnOpenElementModal.addEventListener("click", () => openElementModal(null));
    btnCloseElementModal.addEventListener("click", closeElementModal);
    btnCancelElement.addEventListener("click", closeElementModal);
    elementModalBackdrop.addEventListener("click", e => { if (e.target === elementModalBackdrop) closeElementModal(); });

    btnCreateElement.addEventListener("click", e => {
      e.preventDefault();
      const type = elementTypeSelectEl.value;
      const enabled = elementEnabledCheckEl.checked;

      const floor = getActiveFloor();
      if (!floor) return;

      if (editingElementId) {
        const element = floor.elementList.find(el => el.id === editingElementId);
        if (!element) return;
        element.type = type;
        element.enabled = enabled;
      } else {
        const element = { id: uuid(), type, enabled, xPct: 0.5, yPct: 0.5 };
        floor.elementList.push(element);
      }

      saveState();
      renderMap();
      closeElementModal();
    });

    function escapeHtml(value) {
      return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
    }

    function buildDetailRows() {
      const posMetrics = [
        { name: "CPOS", test: p => (p.tipo || "").toUpperCase() === "CPOS" },
        { name: "SCO", test: p => (p.tipo || "").toUpperCase() === "SCO" },
        { name: "POSm", test: p => (p.tipo || "").toUpperCase() === "POSM" },
        { name: "POSout", test: p => (p.tipo || "").toUpperCase() === "POSOUT" },
        { name: "Perfil Cajero", test: p => (p.perfil || "Cajero") === "Cajero" },
        { name: "Perfil Vendedor", test: p => p.perfil === "Vendedor" },
        { name: "Perfil Red", test: p => p.perfil === "Red" },
        { name: "Factura", test: p => !!p.factura }
      ];

      const elementMetrics = [
        { name: "Consulta precio", type: "CP" },
        { name: "Kiosco", type: "KIOSCO" },
        { name: "CAV", type: "CAV" },
        { name: "Módulo EEFF", type: "MEF" },
        { name: "Punto de red", type: "PR" }
      ];

      const rows = [];
      const posStates = ["HABILITADO", "DESHABILITADO", "ESTACIONAL"];
      const elementStates = ["HABILITADO", "DESHABILITADO"];

      posMetrics.forEach(metric => {
        posStates.forEach(status => {
          const counts = state.floors.map(floor => (floor.posList || []).filter(p => metric.test(p) && normalizePosEstado(p) === status).length);
          const total = counts.reduce((a, b) => a + b, 0);
          if (total > 0) rows.push({ name: metric.name, status, counts, total });
        });
      });

      elementMetrics.forEach(metric => {
        elementStates.forEach(status => {
          const enabledWanted = status === "HABILITADO";
          const counts = state.floors.map(floor => (floor.elementList || []).filter(el => {
            const type = (el.type || el.elementType || el.tipo || "").toUpperCase();
            const enabled = typeof el.enabled === "boolean" ? el.enabled : true;
            return type === metric.type && enabled === enabledWanted;
          }).length);
          const total = counts.reduce((a, b) => a + b, 0);
          if (total > 0) rows.push({ name: metric.name, status, counts, total });
        });
      });

      return rows;
    }

    function openDetailTable() {
      const rows = buildDetailRows();
      const floorHeaders = state.floors.map(f => `<th>${escapeHtml(f.name)}</th>`).join("");

      let body = "";
      if (rows.length === 0) {
        body = `<tr><td colspan="${state.floors.length + 3}"><div class="detail-empty">Todavía no hay POS ni elementos registrados.</div></td></tr>`;
      } else {
        body = rows.map(row => {
          const stateClass = row.status === "HABILITADO" ? "habilitado" : row.status === "DESHABILITADO" ? "deshabilitado" : "estacional";
          const stateLabel = estadoToLabel(row.status);
          const cells = row.counts.map(value => `<td>${value}</td>`).join("");
          return `<tr>
            <td>${escapeHtml(row.name)}</td>
            <td><span class="state-pill ${stateClass}">${escapeHtml(stateLabel)}</span></td>
            ${cells}
            <td>${row.total}</td>
          </tr>`;
        }).join("");
      }

      detailTableContentEl.innerHTML = `
        <table class="detail-table">
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Estado</th>
              ${floorHeaders}
              <th>Total</th>
            </tr>
          </thead>
          <tbody>${body}</tbody>
        </table>`;

      detailTableBackdropEl.classList.add("show");
      detailTableBackdropEl.setAttribute("aria-hidden", "false");
    }

    function closeDetailTable() {
      detailTableBackdropEl.classList.remove("show");
      detailTableBackdropEl.setAttribute("aria-hidden", "true");
    }

    summaryPanelEl.addEventListener("click", e => {
      e.stopPropagation();
      openDetailTable();
    });
    summaryPanelEl.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openDetailTable();
      }
    });
    btnCloseDetailTableEl.addEventListener("click", closeDetailTable);
    detailTableBackdropEl.addEventListener("click", e => {
      if (e.target === detailTableBackdropEl) closeDetailTable();
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && detailTableBackdropEl.classList.contains("show")) closeDetailTable();
    });

    function updateStats() {
      let habilitados = 0, deshabilitados = 0, estacionales = 0;

      let cpos = 0, sco = 0, posm = 0, posout = 0;
      let cajeros = 0, vendedores = 0, redCount = 0;
      let facturaCount = 0;

      let cpCount = 0, kioscoCount = 0, cavCount = 0, mefCount = 0, prCount = 0;

      state.floors.forEach(f => {
        f.posList.forEach(p => {
          const estado = normalizePosEstado(p);
          if (estado === "DESHABILITADO") deshabilitados++;
          else if (estado === "ESTACIONAL") estacionales++;
          else habilitados++;

          const t = (p.tipo || "").toUpperCase();
          if (t === "CPOS") cpos++;
          else if (t === "SCO") sco++;
          else if (t === "POSM") posm++;
          else if (t === "POSOUT") posout++;

          if (p.factura) facturaCount++;

          const perfil = p.perfil || "Cajero";
          if (perfil === "Cajero") cajeros++;
          else if (perfil === "Vendedor") vendedores++;
          else if (perfil === "Red") redCount++;
        });

        f.elementList.forEach(el => {
          const isEnabled = (typeof el.enabled === "boolean") ? el.enabled : true;
          if (!isEnabled) return;

          const t = (el.type || el.elementType || el.tipo || "").toUpperCase();
          if (!t) return;

          if (t === "CP") cpCount++;
          else if (t === "KIOSCO") kioscoCount++;
          else if (t === "CAV") cavCount++;
          else if (t === "MEF") mefCount++;
          else if (t === "PR") prCount++;
        });
      });

      statHabilitadoEl.textContent = habilitados;
      statDeshabilitadoEl.textContent = deshabilitados;
      statEstacionalEl.textContent = estacionales;

      sumPosCposEl.textContent = cpos;
      sumPosScoEl.textContent = sco;
      sumPosPosmEl.textContent = posm;
      sumPosPosoutEl.textContent = posout;
      sumPosFacturaEl.textContent = facturaCount;
      sumPosPerfilCajeroEl.textContent = cajeros;
      sumPosPerfilVendedorEl.textContent = vendedores;
      sumPosPerfilRedEl.textContent = redCount;

      sumElCpEl.textContent = cpCount;
      sumElKioscoEl.textContent = kioscoCount;
      sumElCavEl.textContent = cavCount;
      sumElMefEl.textContent = mefCount;
      sumElPrEl.textContent = prCount;
    }

    // ===== Buscar POS por número y hacerlo brillar 5s =====
    function normalizePosNumber(n) {
      const v = String(n).trim();
      if (v === "") return null;
      const num = Number(v);
      if (Number.isNaN(num) || num < 0 || num > 999) return null;
      return String(Math.min(num, 999));
    }

    function clearAllPosFiltersToShow() {
      filters = { brand: "ALL", tipo: "ALL", perfil: "ALL", estado: "ALL", factura: "ALL" };
      filterBrandEl.value = "ALL";
      filterTipoEl.value = "ALL";
      filterPerfilEl.value = "ALL";
      filterEstadoEl.value = "ALL";
      filterFacturaEl.value = "ALL";
    }

    function findPosByNumberAcrossFloors(numberStr) {
      for (const floor of state.floors) {
        const pos = (floor.posList || []).find(p => String(p.number) === numberStr);
        if (pos) return { floorId: floor.id, posId: pos.id };
      }
      return null;
    }

    function highlightPosById(posId) {
      if (highlightTimeout) {
        clearTimeout(highlightTimeout);
        highlightTimeout = null;
      }
      const prev = mapInnerEl.querySelector(".pos-icon.highlight");
      if (prev) prev.classList.remove("highlight");

      const el = mapInnerEl.querySelector(`.pos-icon[data-pos-id="${posId}"]`);
      if (!el) return false;

      try { el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" }); } catch (_) {}

      el.classList.remove("highlight");
      void el.offsetWidth;
      el.classList.add("highlight");

      highlightTimeout = setTimeout(() => {
        el.classList.remove("highlight");
        highlightTimeout = null;
      }, 5000);

      return true;
    }

    function runPosSearch() {
      const normalized = normalizePosNumber(posSearchInputEl.value);
      if (!normalized) {
        alert("Ingresa un número de POS válido (0 a 999).");
        return;
      }

      const found = findPosByNumberAcrossFloors(normalized);
      if (!found) {
        alert(`No encontré un POS con número ${normalized}.`);
        return;
      }

      clearAllPosFiltersToShow();

      if (state.activeFloorId !== found.floorId) {
        state.activeFloorId = found.floorId;
        renderFloorTabs();
        renderMap();
      } else {
        renderMap();
      }

      setTimeout(() => {
        const ok = highlightPosById(found.posId);
        if (!ok) {
          renderMap();
          setTimeout(() => highlightPosById(found.posId), 50);
        }
      }, 50);

      searchPanelEl.classList.remove("show");
    }

    btnPosSearchEl.addEventListener("click", (e) => {
      e.stopPropagation();
      filterPanelEl.classList.remove("show");
      elementFilterPanelEl.classList.remove("show");
      configPanelEl.classList.remove("show");

      searchPanelEl.classList.toggle("show");
      if (searchPanelEl.classList.contains("show")) {
        setTimeout(() => posSearchInputEl.focus(), 0);
      }
    });

    btnPosSearchGoEl.addEventListener("click", (e) => {
      e.preventDefault();
      runPosSearch();
    });

    posSearchInputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        runPosSearch();
      } else if (e.key === "Escape") {
        searchPanelEl.classList.remove("show");
      }
    });

    // ===== Configuración POS =====
    btnPosConfigEl.addEventListener("click", (e) => {
      e.stopPropagation();
      filterPanelEl.classList.remove("show");
      elementFilterPanelEl.classList.remove("show");
      searchPanelEl.classList.remove("show");

      syncConfigUIFromState();
      configPanelEl.classList.toggle("show");
    });

    btnCfgResetEl.addEventListener("click", (e) => {
      e.preventDefault();
      cfgPosMidFieldEl.value = DEFAULT_POS_ICON_CFG.midField;
      cfgPosIconSizeEl.value = DEFAULT_POS_ICON_CFG.iconSize;
      cfgPosFontSizeEl.value = DEFAULT_POS_ICON_CFG.fontSize;
    });

    btnCfgApplyEl.addEventListener("click", (e) => {
      e.preventDefault();
      posIconCfg.midField = cfgPosMidFieldEl.value;
      posIconCfg.iconSize = cfgPosIconSizeEl.value;
      posIconCfg.fontSize = cfgPosFontSizeEl.value;

      saveState();
      configPanelEl.classList.remove("show");
      renderMap();
    });

    // Filtros POS
    btnFilterEl.addEventListener("click", e => {
      e.stopPropagation();
      elementFilterPanelEl.classList.remove("show");
      searchPanelEl.classList.remove("show");
      configPanelEl.classList.remove("show");
      filterPanelEl.classList.toggle("show");
    });

    btnApplyFilterEl.addEventListener("click", () => {
      filters.brand = filterBrandEl.value;
      filters.tipo = filterTipoEl.value;
      filters.perfil = filterPerfilEl.value;
      filters.estado = filterEstadoEl.value;
      filters.factura = filterFacturaEl.value;
      filterPanelEl.classList.remove("show");
      renderMap();
    });

    btnClearFilterEl.addEventListener("click", () => {
      filters = { brand: "ALL", tipo: "ALL", perfil: "ALL", estado: "ALL", factura: "ALL" };
      filterBrandEl.value = "ALL";
      filterTipoEl.value = "ALL";
      filterPerfilEl.value = "ALL";
      filterEstadoEl.value = "ALL";
      filterFacturaEl.value = "ALL";
      filterPanelEl.classList.remove("show");
      renderMap();
    });

    // Filtros elementos
    btnElementFilterEl.addEventListener("click", e => {
      e.stopPropagation();
      filterPanelEl.classList.remove("show");
      searchPanelEl.classList.remove("show");
      configPanelEl.classList.remove("show");
      elementFilterPanelEl.classList.toggle("show");
    });

    btnApplyElementFilterEl.addEventListener("click", () => {
      elementFilters.type = elementFilterTypeEl.value;
      elementFilters.estado = elementFilterEstadoEl.value;
      elementFilterPanelEl.classList.remove("show");
      renderMap();
    });

    btnClearElementFilterEl.addEventListener("click", () => {
      elementFilters = { type: "ALL", estado: "ALL" };
      elementFilterTypeEl.value = "ALL";
      elementFilterEstadoEl.value = "ALL";
      elementFilterPanelEl.classList.remove("show");
      renderMap();
    });

    // cerrar paneles al click fuera
    document.addEventListener("click", e => {
      if (filterPanelEl.classList.contains("show") && !filterPanelEl.contains(e.target) && e.target !== btnFilterEl) {
        filterPanelEl.classList.remove("show");
      }
      if (elementFilterPanelEl.classList.contains("show") && !elementFilterPanelEl.contains(e.target) && e.target !== btnElementFilterEl) {
        elementFilterPanelEl.classList.remove("show");
      }
      if (searchPanelEl.classList.contains("show") && !searchPanelEl.contains(e.target) && e.target !== btnPosSearchEl) {
        searchPanelEl.classList.remove("show");
      }
      if (configPanelEl.classList.contains("show") && !configPanelEl.contains(e.target) && e.target !== btnPosConfigEl) {
        configPanelEl.classList.remove("show");
      }
    });

    // Pisos
    btnAddFloorEl.addEventListener("click", () => {
      const newId = uuid();
      const n = state.floors.length + 1;
      state.floors.push({ id: newId, name: "Piso " + n, background: null, posList: [], elementList: [] });
      state.activeFloorId = newId;
      saveState();
      renderFloorTabs();
      renderMap();
    });

    btnEditFloorEl.addEventListener("click", () => {
      const floor = getActiveFloor();
      if (!floor) return;

      const activeTab = floorTabsEl.querySelector(".floor-tab.active");
      if (!activeTab) return;

      const originalName = floor.name;
      activeTab.contentEditable = "true";
      activeTab.focus();

      const range = document.createRange();
      range.selectNodeContents(activeTab);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);

      function finishEdit(commit) {
        activeTab.contentEditable = "false";
        activeTab.removeEventListener("blur", onBlur);
        activeTab.removeEventListener("keydown", onKeyDown);

        if (!commit) { activeTab.textContent = originalName; return; }
        const nuevoNombre = activeTab.textContent.trim();
        if (!nuevoNombre) { activeTab.textContent = originalName; return; }
        floor.name = nuevoNombre;
        saveState();
        renderFloorTabs();
        renderMap();
      }

      function onBlur() { finishEdit(true); }
      function onKeyDown(e) {
        if (e.key === "Enter") { e.preventDefault(); finishEdit(true); }
        else if (e.key === "Escape") { e.preventDefault(); finishEdit(false); }
      }

      activeTab.addEventListener("blur", onBlur);
      activeTab.addEventListener("keydown", onKeyDown);
    });

    btnDeleteFloorEl.addEventListener("click", () => {
      if (state.floors.length <= 1) { alert("Debe existir al menos un piso."); return; }

      let message = "Elige el número de piso a eliminar:\n";
      state.floors.forEach((f, idx) => { message += `${idx + 1}. ${f.name}\n`; });

      const input = prompt(message);
      if (!input) return;
      const index = parseInt(input, 10) - 1;
      if (isNaN(index) || index < 0 || index >= state.floors.length) { alert("Selección no válida."); return; }

      const floorToDelete = state.floors[index];
      if (!confirm(`¿Eliminar "${floorToDelete.name}" y todos sus POS y elementos?`)) return;

      state.floors.splice(index, 1);
      if (state.activeFloorId === floorToDelete.id && state.floors.length > 0) state.activeFloorId = state.floors[0].id;

      saveState();
      renderFloorTabs();
      renderMap();
    });

    // Exportar la tienda activa
    function exportStateToFile() {
      try {
        const payload = { version: 3, store:current, name:stores[current], data: {...state,icons:posIconCfg} };
        const json = JSON.stringify(payload, null, 2);
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
        a.href = url;
        a.download = `mapa_pos_paris_${current}_${ts}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch (err) {
        console.error("Error al exportar estado", err);
        alert("Ocurrió un error al exportar el layout.");
      }
    }

    btnExportStateEl.addEventListener("click", exportStateToFile);

    // Cierre tooltip al click fuera
    document.body.addEventListener("click", e => {
      if (currentTooltip && !e.target.closest(".pos-icon") && !e.target.closest(".element-icon") && !e.target.closest(".pos-tooltip")) {
        currentTooltip.remove();
        currentTooltip = null;
        tooltipPinned = false;
        tooltipPinnedIcon = null;
      }
    });

    function runSelfTests() {
      const d = defaultState();
      console.assert(Array.isArray(d.floors) && d.floors.length >= 1, "defaultState debe crear al menos un piso");
      const id1 = uuid();
      const id2 = uuid();
      console.assert(id1 !== id2, "uuid debe generar valores distintos consecutivos");
    }

    const picker = document.getElementById("store");
    const statusEl = document.getElementById("sync");
    const reloadEl = document.getElementById("reload");
    const migrateEl = document.getElementById("migrate");
    const chunk = 1200000;
    let stores = {}, current = "", revision = null, plans = new Map();
    let dirty = false, writing = false, loading = false, conflict = false, reading = false;
    let legacy = null, migrating = false, polling = false;
    const endpoint = id => "/api/stores/" + id;
    const planUrl = (id,ref,i) => endpoint(id) + "/plans/" + ref.key + "/" + i;

    function syncStatus(message, warn = false) {
      statusEl.textContent = message;
      statusEl.classList.toggle("warn",warn);
    }

    function controls() {
      const locked = !current || loading || conflict;
      document.getElementById("summaryPanel").hidden = !current;
      if (!current) floorInfoTextEl.textContent = "";
      picker.disabled = loading || writing || reading || !Object.keys(stores).length;
      document.querySelectorAll(".actions > button, #btnSave").forEach(b => b.disabled = locked);
      btnExportStateEl.disabled = !current || loading;
      btnUploadBgEl.disabled = locked || reading;
      document.querySelector("main").inert = locked;
      document.querySelector("footer").inert = locked;
      reloadEl.hidden = loading || writing || !(conflict || dirty || (!current && picker.value) || !Object.keys(stores).length);
      migrateEl.hidden = locked || !legacy || !!revision || dirty || writing || reading;
    }

    async function request(path, body) {
      const headers = {"X-Mapa":"1"};
      headers.Authorization = "Bearer " + accessKey;
      const res = await fetch(path, {method: body === undefined ? "GET" : "PUT",
        body, headers, cache:"no-store", signal:AbortSignal.timeout(45000)});
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw Object.assign(new Error(err.message || "No se pudo conectar con el servidor."), {code:res.status});
      }
      if (res.headers.get("content-type")?.includes("application/json")) return res.json();
      if (path.includes("/plans/") && res.headers.get("content-type")?.includes("text/plain")) return res.text();
      throw new Error("Respuesta inesperada. Recarga la página.");
    }

    async function loadStore(id) {
      if (loading || writing || reading || activeDrag) { picker.value = current; return; }
      if (dirty && !confirm("Hay cambios sin guardar en " + stores[current] + ". ¿Descartarlos y cargar la versión de la nube? Puedes cancelar y exportar una copia.")) {
        picker.value = current;
        return;
      }
      const prev = current;
      loading = true;
      picker.value = id;
      closeCurrentTooltip();
      for (const panel of [filterPanelEl,elementFilterPanelEl,configPanelEl,searchPanelEl]) panel.classList.remove("show");
      controls();
      syncStatus("Cargando " + stores[id] + "…");
      document.querySelector("main").style.visibility = "hidden";
      document.querySelector("footer").style.visibility = "hidden";
      try {
        const result = await request(endpoint(id));
        const loaded = normalizeLoadedState(result.data || defaultState());
        const photos = new Map();
        for (const f of loaded.floors) {
          const ref = f.background;
          if (!ref) continue;
          const parts = [];
          for (let i=0; i<ref.parts; i+=4) {
            const batch = Array.from({length:Math.min(4,ref.parts-i)},(_,j)=>request(planUrl(id,ref,i+j)));
            parts.push(...await Promise.all(batch));
          }
          f.background = parts.join("");
          photos.set(f.id,{ref,src:f.background});
        }
        if (prev === id && loaded.floors.some(f=>f.id===state.activeFloorId)) loaded.activeFloorId = state.activeFloorId;
        current = id;
        revision = result.revision;
        state = loaded;
        posIconCfg = {...DEFAULT_POS_ICON_CFG, ...loaded.icons};
        plans = photos;
        dirty = conflict = migrating = false;
        clearAllPosFiltersToShow();
        elementFilters = {type:"ALL",estado:"ALL"};
        elementFilterTypeEl.value = elementFilterEstadoEl.value = "ALL";
        posSearchInputEl.value = "";
        syncConfigUIFromState();
        renderFloorTabs();
        renderMap();
        syncStatus(revision ? "Sincronizado" : "Tienda sin datos");
        try { localStorage.setItem("mapapos_last_store",id); } catch {}
      } catch (e) {
        picker.value = prev || id;
        syncStatus("No se cargó " + stores[id] + ". " + (e.code ? e.message : "Revisa la conexión.") + (dirty ? " Hay cambios pendientes." : ""),true);
      } finally {
        loading = false;
        document.querySelector("main").style.visibility = "";
        document.querySelector("footer").style.visibility = "";
        controls();
      }
    }

    async function persist() {
      const id = current;
      const doc = {icons:{...posIconCfg},floors:structuredClone(state.floors.map(f=>({...f,background:null})))};
      const snapshots = state.floors.map(f=>f.background);
      const nextPlans = new Map();
      for (const [n,f] of doc.floors.entries()) {
        const src = snapshots[n];
        if (!src) continue;
        let photo = plans.get(f.id);
        if (photo?.src !== src) {
          const ref = {key:crypto.randomUUID(),parts:Math.ceil(src.length/chunk)};
          if (ref.parts>32) throw Object.assign(new Error("Plano demasiado grande. Máximo 27 MB por piso."),{code:413});
          for (let i=0; i<ref.parts; i++) {
            syncStatus("Guardando plano " + (i+1) + "/" + ref.parts + "…");
            await request(planUrl(id,ref,i),src.slice(i*chunk,(i+1)*chunk));
          }
          photo = {ref,src};
        }
        nextPlans.set(f.id,photo);
        f.background = photo.ref;
      }
      const saved = await request(endpoint(id),JSON.stringify({revision,data:doc}));
      revision = saved.revision;
      plans = nextPlans;
      if (migrating) {
        migrating = false;
        legacy = null;
        try { localStorage.setItem("mapapos_migrated_to",id); } catch {}
      }
    }

    async function saveState() {
      if (!current || loading || conflict) return;
      updateStats();
      dirty = true;
      if (writing) return;
      writing = true;
      controls();
      try {
        while (dirty) {
          dirty = false;
          syncStatus("Guardando…");
          await persist();
        }
        syncStatus("Guardado en la nube");
      } catch (e) {
        dirty = true;
        conflict = e.code === 409;
        syncStatus(conflict ? "Otra versión en la nube. Exporta tu copia antes de recargar." :
          "Sin guardar. " + (e.code ? e.message : "Revisa tu conexión.") + " Pulsa 💾 para reintentar.",true);
      } finally {
        writing = false;
        controls();
      }
    }

    async function checkChanges() {
      if (!current || document.hidden || loading || writing || dirty || polling || reading) return;
      const id = current, old = revision;
      polling = true;
      try {
        const result = await request(endpoint(id)+"?revision");
        if (current !== id || revision !== old || loading || writing || dirty || reading) return;
        if (result.revision !== old) {
          if (activeDrag || currentTooltip || document.querySelector(".show,[contenteditable=true]")) {
            syncStatus("Cambios en otro dispositivo. Se actualizará al cerrar el panel.",true);
          } else await loadStore(id);
        } else if (statusEl.textContent.startsWith("Sin conexión")) syncStatus("Sincronizado");
      } catch {
        if (id === current && !writing && !dirty && !loading) syncStatus("Sin conexión. No se pudo verificar la versión.",true);
      } finally { polling = false; }
    }

    async function findLegacy() {
      try { if (localStorage.getItem("mapapos_migrated_to")) return; } catch {}
      let old = await readStateFromIndexedDb().catch(()=>null);
      try { old ||= JSON.parse(localStorage.getItem(STORAGE_KEY)); } catch {}
      if (old?.floors?.length && (old.floors.length !== 2 ||
          old.floors.some((f,i)=>f.background || f.posList?.length || f.elementList?.length || f.name !== "Piso " + (i+1)))) {
        legacy = old;
      }
    }

    migrateEl.onclick = () => {
      if (!legacy || revision || dirty || writing || loading || reading) return;
      const n = legacy.floors.reduce((sum,f)=>sum+(f.posList?.length||0),0);
      if (!confirm("Este navegador tiene un mapa anterior con " + legacy.floors.length + " pisos y " + n +
          " POS. ¿Subirlo a " + current + " · " + stores[current] + "? La copia local se conservará.")) return;
      state = normalizeLoadedState(structuredClone(legacy));
      for (const f of state.floors) {
        for (const p of f.posList) { p.number = String(p.number); p.factura = !!p.factura; }
        for (const e of f.elementList) e.type ||= e.elementType || e.tipo;
      }
      migrating = true;
      posIconCfg = loadPosIconConfig();
      syncConfigUIFromState();
      renderFloorTabs();
      renderMap();
      saveState();
    };

    picker.onchange = () => loadStore(picker.value);
    reloadEl.onclick = () => picker.value ? loadStore(picker.value) : location.reload();
    document.getElementById("btnSave").onclick = saveState;
    window.addEventListener("beforeunload", e => {
      if (dirty || writing || reading) { e.preventDefault(); e.returnValue = ""; }
    });
    window.addEventListener("online", () => dirty && !conflict ? saveState() : checkChanges());
    document.addEventListener("visibilitychange",checkChanges);
    setInterval(checkChanges,30000);

    async function initApp() {
      runSelfTests();
      state = defaultState();
      controls();
      try {
        for (const [id,name] of Object.entries(stores)) picker.add(new Option(id+" · "+name,id));
        await findLegacy();
        controls();
        let last;
        try { last = localStorage.getItem("mapapos_last_store"); } catch {}
        if (last && Object.hasOwn(stores,last)) await loadStore(last);
        else syncStatus("Selecciona una tienda");
      } catch {
        syncStatus("No se pudo cargar el listado de tiendas.",true);
        controls();
      }
    }
    let accessKey = "";
    const login = document.getElementById("login");
    const keyInput = document.getElementById("key");
    const accessError = document.getElementById("accessError");
    login.addEventListener("cancel",e=>e.preventDefault());
    login.showModal();
    document.getElementById("accessForm").onsubmit = async event => {
      event.preventDefault();
      accessKey = keyInput.value.trim();
      accessError.textContent = "";
      const submit = document.getElementById("submitKey");
      submit.disabled = true;
      submit.textContent = "Verificando…";
      try {
        if (!/^[a-zA-Z0-9_-]{16,80}$/.test(accessKey)) throw Object.assign(new Error("Clave incorrecta."),{code:401});
        stores = await request("/api/stores");
        keyInput.value = "";
        login.close();
        await initApp();
      } catch(e) {
        accessKey = "";
        accessError.textContent = e.code === 401 ? e.message : "No se pudo conectar. Inténtalo otra vez.";
        keyInput.select();
      } finally {
        submit.disabled = false;
        submit.textContent = "Ingresar";
      }
    };
    document.getElementById("logout").onclick = () => {
      if (!writing && !reading && !dirty) location.reload();
      else syncStatus("Hay cambios pendientes. Guarda antes de salir.",true);
    };
