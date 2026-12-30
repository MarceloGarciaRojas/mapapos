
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

      closeCurrentTooltip();
      mapInnerEl.innerHTML = "";
      mapInnerEl.classList.remove("placeholder");
      fitMap();

      if (!floor.background) {
        mapInnerEl.classList.add("placeholder");
        mapInnerEl.textContent = editMode ? "Sube el plano del piso para comenzar." : "Este piso aún no tiene plano.";
      } else {
        const img = document.createElement("img");
        img.onload=fitMap;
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

      makeDraggable(el, pos, () => showTooltip(el, pos));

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

      makeDraggable(el, element, () => showElementTooltip(el, element));

      mapInnerEl.appendChild(el);
    }

    // Selección temporal. Cada referencia pertenece al piso que se está mostrando.
    const multiButton = document.getElementById("btnMulti");
    const moveGroup = document.getElementById("moveGroup");
    const groupDialog = document.getElementById("groupDialog");
    const groupTarget = document.getElementById("groupTarget");
    const selectedItems = new Set();
    let selecting = false;

    // Nunca se guarda en la tienda, en un respaldo ni en el navegador.
    let editMode = false;
    const modeSwitch = document.getElementById("modeSwitch");

    function applyMode(enabled) {
      editMode = enabled;
      document.body.classList.toggle("edit-mode", enabled);
      modeSwitch.setAttribute("aria-checked", String(enabled));
      modeSwitch.title = enabled ? "Volver a visualizar" : "Activar edición";
      multiButton.title = enabled ? "Seleccionar varios POS y elementos" : "Activa Edición para seleccionar varios";
      closeCurrentTooltip();
      for (const panel of [filterPanelEl, elementFilterPanelEl, configPanelEl, searchPanelEl]) {
        panel.classList.remove("show");
      }
      if (!enabled) {
        if (groupDialog.open) groupDialog.close();
        if (selecting) setSelecting(false);
        closeModal();
        closeElementModal();
      }
      controls();
      if (current) {
        renderFloorTabs();
        renderMap();
      }
    }

    modeSwitch.onclick = () => {
      if (!current || activeDrag || loading || writing || reading || conflict) return;
      applyMode(!editMode);
    };
    // El historial también puede restaurar la página completa sin ejecutar initApp.
    window.addEventListener("pageshow", event => {
      if (event.persisted) applyMode(false);
    });

    function updateSelection() {
      moveGroup.disabled = !selectedItems.size;
      document.getElementById("groupCount").textContent = selectedItems.size;
      document.getElementById("groupHint").textContent = selectedItems.size
        ? "Haz clic de nuevo para desmarcar." : "Marca los POS y elementos que quieres mover.";
    }

    function toggleItem(el, obj) {
      const checked = !selectedItems.has(obj);
      if (checked) selectedItems.add(obj);
      else selectedItems.delete(obj);
      el.setAttribute("aria-checked", String(checked));
      mapInnerEl.querySelector(".map-front")?.classList.remove("map-front");
      if (checked) el.classList.add("map-front");
      updateSelection();
    }

    function setSelecting(enabled) {
      closeCurrentTooltip();
      selecting = enabled;
      selectedItems.clear();
      document.querySelector(".map-panel").classList.toggle("selecting",enabled);
      document.querySelector("header").inert = enabled;
      document.querySelector("footer").inert = enabled;
      multiButton.setAttribute("aria-pressed",String(enabled));
      multiButton.title = enabled ? "Salir sin mover (Esc)" : "Seleccionar varios POS y elementos";
      document.getElementById("multiLabel").textContent = enabled ? "Cancelar" : "Seleccionar";
      moveGroup.hidden = !enabled;
      document.getElementById("groupHint").hidden = !enabled;
      updateSelection();
      renderMap();
    }

    multiButton.onclick = () => {
      if (!editMode) return;
      if (selecting) { setSelecting(false); return; }
      if (!current || loading || writing || reading || activeDrag || conflict) return;
      if (state.floors.length < 2) return alert("Agrega otro piso para poder mover la selección.");
      if (!mapInnerEl.querySelector(".pos-icon, .element-icon")) return alert("No hay POS ni elementos visibles para seleccionar en este piso.");
      for (const panel of [filterPanelEl,elementFilterPanelEl,configPanelEl,searchPanelEl]) panel.classList.remove("show");
      setSelecting(true);
    };

    document.addEventListener("keydown", e => {
      if (selecting && e.key === "Escape" && !groupDialog.open) {
        setSelecting(false);
        multiButton.focus();
      }
    });

    moveGroup.onclick = () => {
      if (!editMode) return;
      if (!selecting || !selectedItems.size) return;
      const source = getActiveFloor();
      const pos = source.posList.filter(item => selectedItems.has(item)).length;
      const others = selectedItems.size - pos;
      const detail = [pos && pos + " POS", others && others + (others === 1 ? " elemento" : " elementos")].filter(Boolean).join(" y ");
      document.getElementById("groupDetail").textContent = detail + " de " + source.name + " · " + stores[current];
      groupTarget.replaceChildren();
      for (const floor of state.floors) {
        if (floor !== source) groupTarget.add(new Option(floor.name,floor.id));
      }
      groupDialog.showModal();
    };
    document.getElementById("groupBack").onclick = () => groupDialog.close();

    function transferSelected(source, target, selected) {
      // Los respaldos antiguos pueden reutilizar un mismo ID en pisos distintos.
      for (const field of ["posList","elementList"]) {
        const used = new Set(target[field].map(item => item.id));
        const moving = source[field].filter(item => selected.has(item));
        source[field] = source[field].filter(item => !selected.has(item));
        for (const item of moving) {
          if (used.has(item.id)) item.id = uuid();
          used.add(item.id);
          target[field].push(item);
        }
      }
    }

    document.getElementById("confirmGroup").onclick = async () => {
      if (!editMode) return;
      const source = getActiveFloor();
      const target = state.floors.find(f => f.id === groupTarget.value);
      if (!selecting || !target || source === target || !selectedItems.size || writing || loading || conflict) return;
      groupDialog.close();
      transferSelected(source,target,selectedItems);
      state.activeFloorId = target.id;
      setSelecting(false);
      renderFloorTabs();
      await saveState();
    };

    function makeDraggable(el, obj, onQuickClick) {
      function bringToFront() {
        closeCurrentTooltip();
        mapInnerEl.querySelector(".map-front")?.classList.remove("map-front");
        el.classList.add("map-front");
      }
      if (!editMode) {
        // En Visualizar no se registran eventos de arrastre ni se modifican coordenadas.
        el.setAttribute("role","button");
        el.tabIndex = 0;
        el.setAttribute("aria-label", el.dataset.posId ? "POS " + obj.number : obj.type);
        const inspect = () => { bringToFront(); onQuickClick(); };
        el.addEventListener("click", e => { e.stopPropagation(); inspect(); });
        el.addEventListener("keydown", e => {
          if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
            e.preventDefault();
            inspect();
          }
        });
        return;
      }
      if (selecting) {
        el.setAttribute("role","checkbox");
        el.setAttribute("aria-label",el.dataset.posId ? "POS " + obj.number : obj.type);
        el.setAttribute("aria-checked",String(selectedItems.has(obj)));
        el.tabIndex = 0;
        el.addEventListener("click", e => {
          e.stopPropagation();
          toggleItem(el,obj);
        });
        el.addEventListener("keydown", e => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            if (!e.repeat) toggleItem(el,obj);
          }
        });
        return;
      }
      const MAX_CLICK_MS = 1000;
      const MOVE_TOLERANCE_PX = 5;

      function onPointerDown(e) {
        if (e.target.closest(".pos-tooltip") || e.target.tagName === "BUTTON") return;

        if (!editMode) return;
        bringToFront();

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
        if (!editMode || !activeDrag || activeDrag.el !== el) return;
        const drag = activeDrag;
        const { rect, obj, offsetX, offsetY } = drag;

        if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > MOVE_TOLERANCE_PX) {
          drag.moved = true;
        }

        if(!drag.moved)return;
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

    function closeCurrentTooltip() {
      currentTooltip?.remove();
      currentTooltip = null;
    }

    function placeTooltip(el, tooltip) {
      tooltip.addEventListener("click", e => e.stopPropagation());
      mapInnerEl.appendChild(tooltip);
      currentTooltip = tooltip;

      // Dejar visible el ícono completo y mantener el menú dentro del área del plano.
      const area = mapInnerEl.parentElement.getBoundingClientRect();
      const map = mapInnerEl.getBoundingClientRect();
      const icon = el.getBoundingClientRect();
      const { width, height } = tooltip.getBoundingClientRect();
      const gap = 8;
      const center = icon.left + icon.width / 2;
      const left = Math.max(area.left + gap, Math.min(center - width / 2, area.right - gap - width));
      const above = icon.top - area.top - gap * 2;
      const below = area.bottom - icon.bottom - gap * 2;
      const openAbove = above >= height || above > below;
      const space = openAbove ? above : below;
      if (height > space) {
        tooltip.style.maxHeight = Math.max(0, space) + "px";
        tooltip.style.overflowY = "auto";
      }
      const top = openAbove ? icon.top - gap - Math.min(height, space) : icon.bottom + gap;
      tooltip.style.left = (left - map.left - mapInnerEl.clientLeft) + "px";
      tooltip.style.top = (top - map.top - mapInnerEl.clientTop) + "px";
    }

    // ===== Mover POS / elementos entre pisos =====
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
      if (!editMode) return;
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
      if (!editMode) return;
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

      if (!editMode) tooltip.querySelector(".pos-tooltip-actions").remove();
      placeTooltip(el, tooltip);
      if (!editMode) return;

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
        closeCurrentTooltip();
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

      if (!editMode) tooltip.querySelector(".pos-tooltip-actions").remove();
      placeTooltip(el, tooltip);
      if (!editMode) return;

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
        closeCurrentTooltip();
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
      if (!editMode) return;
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
      reader.onload = async ev => {
        try {
          await verifyImage(ev.target.result);
          if (!editMode || !state.floors.includes(floor)) return;
          floor.background = ev.target.result;
          saveState();
          renderMap();
        } catch(err){alert(err.message)}
        finally {reading=false;controls()}
      };
      reader.onerror = () => {reading=false;controls();syncStatus("No se pudo leer el plano.",true)};
      reader.readAsDataURL(file);
      e.target.value = "";
    });

    function openModal(pos) {
      if (!editMode) return;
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
      if (!editMode) return;
      e.preventDefault();
      const brand = brandSelectEl.value;
      const number = numberInputEl.value.trim();
      if(!/^\d{1,3}$/.test(number))return alert("Ingresa de 1 a 3 dígitos.");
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
      if (!editMode) return;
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
      if (!editMode) return;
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

    const searchKind = document.getElementById("searchKind");
    const elementMatches = document.getElementById("elementMatches");
    function refreshSearch() {
      const type = searchKind.value;
      const isPos = type === "POS";
      document.getElementById("numberSearch").hidden = !isPos;
      elementMatches.hidden = isPos;
      elementMatches.replaceChildren();
      if (isPos) return;

      for (const floor of state.floors) {
        const matches = floor.elementList.filter(item => item.type.toUpperCase() === type);
        if (!matches.length) continue;
        const btn = document.createElement("button");
        btn.className = "btn-small";
        btn.textContent = floor.name + " · " + matches.length;
        btn.onclick = () => {
          elementFilters = {type:"ALL",estado:"ALL"};
          elementFilterTypeEl.value = elementFilterEstadoEl.value = "ALL";
          state.activeFloorId = floor.id;
          renderFloorTabs();
          renderMap();
          const ids = new Set(matches.map(item => item.id));
          for (const icon of mapInnerEl.querySelectorAll(".element-icon")) {
            if (!ids.has(icon.dataset.elementId)) continue;
            icon.classList.add("highlight");
            setTimeout(() => icon.classList.remove("highlight"), 5000);
          }
          searchPanelEl.classList.remove("show");
        };
        elementMatches.appendChild(btn);
      }
      if (!elementMatches.children.length) elementMatches.textContent = "No hay coincidencias en esta tienda.";
    }
    searchKind.onchange = refreshSearch;

    btnPosSearchEl.addEventListener("click", (e) => {
      e.stopPropagation();
      filterPanelEl.classList.remove("show");
      elementFilterPanelEl.classList.remove("show");
      configPanelEl.classList.remove("show");

      searchPanelEl.classList.toggle("show");
      if (searchPanelEl.classList.contains("show")) {
        searchKind.value = "POS";
        refreshSearch();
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
      if (!editMode) return;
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
      if (!editMode) return;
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
      if (!editMode) return;
      if(state.floors.length>=100)return alert("Máximo 100 pisos por tienda.");
      const newId = uuid();
      const n = state.floors.length + 1;
      state.floors.push({ id: newId, name: "Piso " + n, background: null, posList: [], elementList: [] });
      state.activeFloorId = newId;
      saveState();
      renderFloorTabs();
      renderMap();
    });

    btnEditFloorEl.addEventListener("click", () => {
      if (!editMode) return;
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

        if (!editMode || !commit) { activeTab.textContent = originalName; return; }
        const nuevoNombre = activeTab.textContent.trim().slice(0,200);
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
      if (!editMode) return;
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

    // Cierre tooltip al click fuera
    document.body.addEventListener("click", e => {
      if (currentTooltip && !e.target.closest(".pos-icon") && !e.target.closest(".element-icon") && !e.target.closest(".pos-tooltip")) {
        closeCurrentTooltip();
      }
    });

    function runSelfTests() {
      const d = defaultState();
      console.assert(Array.isArray(d.floors) && d.floors.length >= 1, "defaultState debe crear al menos un piso");
      const id1 = uuid();
      const id2 = uuid();
      console.assert(id1 !== id2, "uuid debe generar valores distintos consecutivos");
    }

const $=id=>document.getElementById(id);
let exporting=false;
const backup=$('backup'),fileInput=$('backupFile');
$('btnSave').onclick=()=>{
  $('backupTitle').textContent=editMode?'Guardar o cargar':'Descargar respaldo';
  $('backupStore').textContent=current+' · '+stores[current];
  $('saveCloud').disabled=!editMode||conflict||writing;
  $('loadJSON').disabled=!editMode||conflict||writing||dirty;
  $('backupInfo').textContent=conflict?'Guarda una copia JSON y recarga la tienda para ver los cambios del otro dispositivo.':
    writing?'Se están guardando los cambios.':dirty?'Hay cambios pendientes. Guárdalos antes de cargar un archivo.':'';
  backup.showModal();
};
$('cancelBackup').onclick=()=>backup.close();
$('saveCloud').onclick=()=>{backup.close();saveState()};
$('saveJSON').onclick=()=>{
  try{
    const payload={version:3,store:current,name:stores[current],data:{...state,icons:posIconCfg}};
    const url=URL.createObjectURL(new Blob([JSON.stringify(payload)],{type:'application/json'}));
    const a=document.createElement('a'); a.href=url;
    a.download='Mapa_POS_'+current+'_'+filename(stores[current])+'_'+new Date().toISOString().slice(0,19).replace(/[T:]/g,'-')+'.json';
    document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),60000);backup.close();
  }catch{$('backupInfo').textContent='No se pudo generar el respaldo. Revisa la memoria disponible.'}
};
$('loadJSON').onclick=()=>fileInput.click();
backup.oncancel=e=>{if(reading)e.preventDefault()};
async function verifyImage(src){
  if(typeof src!=='string'||src.length>chunk*32||!/^data:image\/(png|jpeg|webp|gif|avif|bmp|svg\+xml);base64,/i.test(src))
    throw Error('Formato o tamaño del plano no admitido.');
  const img=new Image();img.src=src;
  await img.decode().catch(()=>{throw Error('No se pudo abrir uno de los planos.')});
}
async function readBackup(raw){
  if(raw?.store!=null&&String(raw.store)!==current)throw Error('El respaldo pertenece al local '+String(raw.store).slice(0,10)+'. Selecciona esa tienda para cargarlo.');
  const data=raw?.data??raw;
  if(!Array.isArray(data?.floors)||!data.floors.length||data.floors.length>100)throw Error('El archivo debe contener entre 1 y 100 pisos.');
  const checked=(ok)=>{if(!ok)throw Error('El respaldo contiene datos incompletos o no válidos.')};
  const text=v=>typeof v==='string'&&v.trim().length>0&&v.length<=200;
  const icons=data.icons??{...posIconCfg};
  checked(['brand','number','tipo','perfil','factura'].includes(icons.midField)&&[icons.iconSize,icons.fontSize].every(x=>['sm','md','lg'].includes(x)));
  const result={floors:[],icons:{midField:icons.midField,fontSize:icons.fontSize,iconSize:icons.iconSize}};
  const uniqueId=(v,used)=>{
    const id=typeof v==='string'&&/^[\w-]{1,80}$/.test(v)?v:crypto.randomUUID();
    checked(!used.has(id));used.add(id);return id;
  };
  const floors=new Set();
  for(const f of data.floors){
    checked(text(f?.name)&&Array.isArray(f.posList)&&Array.isArray(f.elementList??[]));
    const id=uniqueId(f.id,floors),posIds=new Set(),elIds=new Set();
    const background=f.background||null;
    if(background)await verifyImage(background);
    const point=(p,ids)=>{
      checked(p&&[p.xPct,p.yPct].every(v=>Number.isFinite(v)&&v>=0&&v<=1));
      return {id:uniqueId(p.id,ids),xPct:p.xPct,yPct:p.yPct};
    };
    const posList=f.posList.map(p=>{
      const pt=point(p,posIds);
      checked(text(p.brand)&&text(p.tipo)&&text(p.perfil??'Cajero')&&/^\d{1,3}$/.test(String(p.number)));
      return {...pt,brand:p.brand,tipo:p.tipo,perfil:p.perfil??'Cajero',number:String(p.number),estado:normalizePosEstado(p),factura:!!p.factura};
    });
    const elementList=(f.elementList??[]).map(e=>{
      const pt=point(e,elIds),type=e.type||e.elementType||e.tipo;
      checked(text(type));return {...pt,type,enabled:!!(e.enabled??e.habilitado??true)};
    });
    result.floors.push({id,name:f.name,background,posList,elementList});
  }
  const size=new Blob([JSON.stringify({...result,floors:result.floors.map(f=>({...f,background:null}))})]).size;
  if(size>1480000)throw Error('El respaldo contiene demasiados elementos.');
  result.activeFloorId=floors.has(data.activeFloorId)?data.activeFloorId:result.floors[0].id;
  return result;
}
fileInput.onchange=async()=>{
  const file=fileInput.files[0]; fileInput.value='';
  if(!editMode||!file||!current||dirty||writing||loading||conflict||reading)return;
  reading=true; controls();backup.querySelectorAll('button').forEach(b=>b.disabled=true);
  $('backupInfo').textContent='Revisando el archivo…';
  try{
    const raw=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
    const next=await readBackup(raw);
    if(!editMode)return;
    const totals=field=>next.floors.reduce((n,f)=>n+f[field].length,0);
    $('backupInfo').textContent='';
    if(!confirm('¿Cargar el respaldo en '+current+' · '+stores[current]+'?\n\n'+next.floors.length+' pisos, '+totals('posList')+' POS y '+totals('elementList')+' elementos.\n\nSe reemplazarán todos los datos de esta tienda en la nube.'))return;
    state=next;posIconCfg={...next.icons};migrating=false;
    clearAllPosFiltersToShow();elementFilters={type:'ALL',estado:'ALL'};
    elementFilterTypeEl.value=elementFilterEstadoEl.value='ALL';
    syncConfigUIFromState();renderFloorTabs();renderMap();backup.close();
    await saveState();
  }catch(err){
    $('backupInfo').textContent=err instanceof SyntaxError?'El archivo no es un JSON válido.':err.message;
  }finally{
    reading=false;controls();backup.querySelectorAll('button').forEach(b=>b.disabled=false);
  }
};
// Las coordenadas se refieren a la imagen, sin las bandas laterales de la pantalla.
function fitMap(){
  const img=mapInnerEl.querySelector('img'),area=mapInnerEl.parentElement;
  if(!img?.naturalWidth){mapInnerEl.style.width=mapInnerEl.style.height='';return}
  const scale=Math.min((area.clientWidth-24)/img.naturalWidth,(area.clientHeight-24)/img.naturalHeight);
  mapInnerEl.style.width=Math.floor(scale*img.naturalWidth)+'px';
  mapInnerEl.style.height=Math.floor(scale*img.naturalHeight)+'px';
}
new ResizeObserver(fitMap).observe(mapInnerEl.parentElement);
$('summaryToggle').onclick=()=>summaryPanelEl.classList.toggle('open');

// PDF con una imagen JPEG por página. Los offsets se calculan en bytes.
function makePDF(pages) {
  const chunks=[],offsets=[0], enc=new TextEncoder();
  let n=0;
  function append(b){ if(typeof b==='string') b=enc.encode(b); chunks.push(b); n+=b.byteLength }
  function start(i){offsets[i]=n;append(i+' 0 obj\n')}
  append('%PDF-1.4\n%âãÏÓ\n');
  start(1); append('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  start(2); append('<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(3+3*i)+' 0 R').join(' ')+'] >>\nendobj\n');
  pages.forEach(({w,h,bytes},i)=>{
    const id=3+i*3, width=w>=h?842:595,height=w>=h?595:842;
    const s=Math.min((width-24)/w,(height-24)/h),x=(width-w*s)/2,y=(height-h*s)/2;
    const op='q '+[w*s,0,0,h*s,x,y].map(v=>v.toFixed(3)).join(' ')+' cm /Map Do Q\n';
    start(id);append(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Map ${id+1} 0 R >> >> /Contents ${id+2} 0 R >>\nendobj\n`);
    start(id+1);append(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`);
    append(bytes);append('\nendstream\nendobj\n');
    start(id+2);append('<< /Length '+op.length+' >>\nstream\n'+op+'endstream\nendobj\n');
  });
  const xref=n;
  append('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
  offsets.slice(1).forEach(o=>append(String(o).padStart(10,'0')+' 00000 n \n'));
  append('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
  return new Blob(chunks,{type:'application/pdf'});
}
// ZIP sin recomprimir las imágenes.
function makeZIP(files){
  const table=Uint32Array.from({length:256},(_,v)=>{
    for(let i=0;i<8;i++)v=(v>>>1)^((v&1)?0xedb88320:0);
    return v;
  });
  function record(len,values){
    const b=new Uint8Array(len),d=new DataView(b.buffer);
    for(const [offset,v,size] of values) d[size===4?'setUint32':'setUint16'](offset,v,true);
    return b;
  }
  const data=[],dir=[]; let offset=0,dirlen=0;
  const now=new Date(),date=((now.getFullYear()-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();
  for(const {name,bytes} of files){
    const title=new TextEncoder().encode(name);
    let crc=-1;for(const b of bytes)crc=table[(crc^b)&255]^(crc>>>8);
    const header=record(26,[[0,20],[2,2048],[8,date],[10,~crc,4],[14,bytes.length,4],[18,bytes.length,4],[22,title.length]]);
    data.push(record(4,[[0,0x04034b50,4]]),header,title,bytes);
    dir.push(record(6,[[0,0x02014b50,4],[4,20]]),header,record(14,[[10,offset,4]]),title);
    offset+=30+title.length+bytes.length; dirlen+=46+title.length;
  }
  return new Blob([...data,...dir,record(22,[[0,0x06054b50,4],[8,files.length],[10,files.length],[12,dirlen,4],[16,offset,4]])],{type:'application/zip'});
}
async function paintFloor(floor,format){
  const img=floor.background?new Image():null;
  if(img){img.src=floor.background; await img.decode()}
  const ratio=img?img.naturalWidth/img.naturalHeight:1.6;
  // Unidades lógicas sobre el plano completo, independientes de la pantalla.
  const w=Math.min(1440,1120*ratio), h=w/ratio;
  const scale=Math.min(3,4000/(w+80),4000/(h+150));
  const canvas=document.createElement('canvas');
  canvas.width=Math.ceil((w+80)*scale); canvas.height=Math.ceil((h+150)*scale);
  const ctx=canvas.getContext('2d');
  ctx.scale(scale,scale);
  function box(x,y,width,height,r,bg,line){
    ctx.beginPath();ctx.roundRect(x,y,width,height,r);ctx.fillStyle=bg;ctx.fill();
    if(line){ctx.strokeStyle=line;ctx.lineWidth=1.8;ctx.stroke()}
  }
  function label(str,x,y,size,max,color='#132643',weight=600,align='center'){
    ctx.fillStyle=color;ctx.font=weight+' '+size+'px Arial, sans-serif';ctx.textAlign=align;
    ctx.textBaseline='middle';ctx.fillText(String(str),x,y,max);
  }
  box(0,0,w+81,h+151,0,'#fff');
  label('MAPA DE POS PARIS    /    '+current+' · '+stores[current],40,24,13,w,'#2563eb',700,'left');
  label(floor.name,40,55,24,w*.60,'#132643',700,'left');
  label(floor.posList.length+' POS   ·   '+floor.elementList.length+' elementos',w+40,55,15,w*.37,'#435572',500,'right');
  ctx.translate(40,90);
  if(img) ctx.drawImage(img,0,0,w,h);
  else box(0,0,w,h,4,'#f8fafc','#e2e8f0');
  const palette={CP:['#fb923c','#f97316','#111827'],KIOSCO:['#bfdbfe','#3b82f6','#1e3a8a'],CAV:['#e9d5ff','#a855f7','#581c87'],MEF:['#fed7aa','#92400e','#3b1f0a'],PR:['#d1fae5','#16a34a','#064e3b']};
  for(const el of floor.elementList){
    const x=el.xPct*w,y=el.yPct*h, type=el.type.toUpperCase();
    const [bg,line,ink]=el.enabled?(palette[type]||['#fff','#667085','#222']):['#fee2e2','#dc2626','#7f1d1d'];
    box(x-11,y-11,22,22,11,bg,line);label(type==='KIOSCO'?'K':type,x,y,9,18,ink);
  }
  const colors={HABILITADO:'#16a34a',DESHABILITADO:'#dc2626',ESTACIONAL:'#f97316'};
  const bw={sm:34,md:42,lg:56}[posIconCfg.iconSize],fs={sm:8,md:9,lg:11}[posIconCfg.fontSize],bh=fs*3+11;
  for(const p of floor.posList){
    const x=p.xPct*w,y=p.yPct*h,color=colors[normalizePosEstado(p)];
    box(x-bw/2,y-bh/2,bw,bh,6,'white',color);
    label(p.brand,x,y-fs-2,fs,bw-5);
    label(getPosMidValue(p),x,y,fs,bw-5);
    box(x-bw/2+4,y+fs/2+2,bw-8,.7,0,'#cbd5e1');
    label(p.tipo,x-4,y+fs+3,fs-1,bw-14,'#475569');
    box(x+bw/2-10,y+fs,6,6,3,color);
  }
  const legend=['Habilitado','Deshabilitado','Estacional'];
  Object.values(colors).forEach((c,i)=>{
    const x=i*Math.min(138,w/3);box(x,h+31,9,9,5,c);label(legend[i],x+15,h+36,12,Math.max(2,w/3-17),'#475569',500,'left');
  });
  const type=format==='png'?'image/png':'image/jpeg';
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,type,.96));
  if(!blob||blob.type!==type) throw Error('No se pudo generar la imagen de '+floor.name);
  const result={w:canvas.width,h:canvas.height,bytes:new Uint8Array(await blob.arrayBuffer())};
  canvas.width=canvas.height=1;return result;
}
function filename(s){return s.normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu,'_').slice(0,70)}
const expDlg=$('exportDialog'), list=$('floorSelection'),download=$('download');
function updateExport(){
  const count=list.querySelectorAll('input:checked').length;
  const pdf=$('format').value==='pdf';
  download.disabled=!count;
  $('markAll').textContent=count===state.floors.length?'Desmarcar todos':'Seleccionar todos';
  $('expHelp').textContent=!count?'Selecciona al menos un piso.':pdf?'Un PDF con una página por piso.':count>1?'Un ZIP con una imagen por piso.':'Una imagen del piso seleccionado.';
}
btnExportStateEl.onclick=()=>{
  list.replaceChildren();$('expStore').textContent=current+' · '+stores[current];
  state.floors.forEach((f,i)=>{
    const line=document.createElement('label'),input=document.createElement('input');
    input.type='checkbox';input.value=i;input.checked=f.id===state.activeFloorId;
    const name=document.createElement('span'), counts=document.createElement('small');
    name.textContent=f.name; counts.textContent=f.posList.length+' POS · '+f.elementList.length+' elem.';
    line.append(input,name,counts);list.append(line);
  });
  updateExport();expDlg.showModal();
};
list.onchange=$('format').onchange=updateExport;
$('markAll').onclick=()=>{
  const all=!!list.querySelector('input:not(:checked)');
  list.querySelectorAll('input').forEach(x=>x.checked=all);updateExport();
};
$('cancelExport').onclick=()=>expDlg.close();
expDlg.oncancel=e=>{if(exporting)e.preventDefault()};
download.onclick=async()=>{
  const indices=[...list.querySelectorAll('input:checked')].map(x=>Number(x.value));
  if(!indices.length||exporting)return;
  exporting=true;$('exportControls').disabled=true;
  const format=$('format').value,base='Mapa_POS_'+current+'_'+filename(stores[current]),files=[];
  try{
    for(const i of indices){
      const f=state.floors[i];download.textContent='Generando '+(files.length+1)+' de '+indices.length+'…';
      files.push({...await paintFloor(f,format),name:base+'_'+(i+1)+'_'+filename(f.name)+'.'+format});
    }
    const pdf=format==='pdf',many=files.length>1;
    const blob=pdf?makePDF(files):many?makeZIP(files):new Blob([files[0].bytes],{type:format==='png'?'image/png':'image/jpeg'});
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);
    a.download=pdf?base+'.pdf':many?base+'.zip':files[0].name;
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);expDlg.close();
  }catch(err){alert('No se pudo exportar. '+err.message)}
  finally{exporting=false;download.textContent='Descargar';$('exportControls').disabled=false}
};

    const moreButton = $("btnMore");
    const toolsMenu = $("quickTools");
    function showTools(open) {
      toolsMenu.classList.toggle("expanded",open);
      moreButton.setAttribute("aria-expanded", String(open));
    }
    moreButton.onclick = () => showTools(!toolsMenu.classList.contains("expanded"));
    document.addEventListener("click", e => {
      if (!moreButton.contains(e.target)) showTools(false);
    }, true);
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && toolsMenu.classList.contains("expanded")) {
        showTools(false);
        moreButton.focus();
      }
    });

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
      statusEl.parentElement.classList.toggle("busy",/^(Guardando|Cargando)/.test(message));
      statusEl.classList.toggle("warn",warn);
    }

    function controls() {
      const locked = !current || loading || conflict || reading;
      picker.disabled = loading || writing || reading || !Object.keys(stores).length;
      document.querySelectorAll(".actions > button, .quick-tools > button, #btnSave").forEach(b => b.disabled = locked);
      btnExportStateEl.disabled = $("btnSave").disabled = !current || loading || reading;
      document.querySelector("main").inert = locked;
      document.querySelector("footer").inert = locked || selecting;
      modeSwitch.disabled = locked || writing;
      multiButton.disabled = !editMode || locked || writing;
      for (const button of [btnUploadBgEl,btnOpenModal,btnOpenElementModal,btnPosConfigEl,
          btnAddFloorEl,btnEditFloorEl,btnDeleteFloorEl,btnCreatePos,btnCreateElement,btnCfgApplyEl]) {
        button.disabled = locked || !editMode;
      }
      $("btnSave").title = editMode ? "Guardar o cargar datos · JSON y nube" : "Descargar respaldo JSON";
      $("btnSave").setAttribute("aria-label", $("btnSave").title);
      reloadEl.hidden = loading || writing || !(conflict || dirty || (!current && picker.value) || !Object.keys(stores).length);
      migrateEl.hidden = !editMode || locked || !legacy || !!revision || dirty || writing || reading;
    }

    async function request(path, body) {
      if (body !== undefined && !editMode) throw new Error("Activa Edición para guardar cambios.");
      const headers = {"X-Mapa":"1"};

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
      if (selecting || loading || writing || reading || activeDrag || exporting || document.querySelector(".modal-backdrop.show")) { picker.value = current; return; }
      if (dirty && !confirm("Hay cambios sin guardar en " + stores[current] + ". ¿Descartarlos y cargar la versión de la nube? Puedes cancelar y guardar una copia JSON con 💾.")) {
        picker.value = current;
        return;
      }
      const prev = current;
      loading = true;
      picker.value = id;
      closeCurrentTooltip();
      for (const panel of [filterPanelEl,elementFilterPanelEl,configPanelEl,searchPanelEl]) panel.classList.remove("show");
      controls();
      syncStatus("Cargando datos de la tienda " + stores[id] + "…");
      $("loadingStoreName").textContent = id + " · " + stores[id];
      $("storeLoading").hidden = false;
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
        summaryPanelEl.classList.remove("open");
        clearAllPosFiltersToShow();
        elementFilters = {type:"ALL",estado:"ALL"};
        elementFilterTypeEl.value = elementFilterEstadoEl.value = "ALL";
        posSearchInputEl.value = "";
        syncConfigUIFromState();
        renderFloorTabs();
        renderMap();
        const image = mapInnerEl.querySelector("img");
        try {
          if (image?.decode) await image.decode();
          syncStatus(revision ? "Sincronizado" : "Tienda sin datos");
        } catch {
          syncStatus("Se cargaron los datos, pero no se pudo mostrar el plano de este piso.", true);
        }
        try { localStorage.setItem("mapapos_last_store",id); } catch {}
      } catch (e) {
        picker.value = prev || id;
        syncStatus("No se cargó " + stores[id] + ". " + (e.code ? e.message : "Revisa la conexión.") + (dirty ? " Hay cambios pendientes." : ""),true);
      } finally {
        loading = false;
        $("storeLoading").hidden = true;
        document.querySelector("main").style.visibility = "";
        document.querySelector("footer").style.visibility = "";
        controls();
      }
    }

    async function persist() {
      const id = current;
      const doc = structuredClone({icons:{...posIconCfg},floors:state.floors.map(f=>({...f,background:null}))});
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
      if (!editMode) return;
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
        syncStatus(conflict ? "Otra versión en la nube. Guarda un JSON con 💾 antes de recargar." :
          "Sin guardar. " + (e.code ? e.message : "Revisa tu conexión.") + " Pulsa 💾 y elige Guardar ahora en la nube.",true);
      } finally {
        writing = false;
        controls();
      }
    }

    async function checkChanges() {
      if (selecting || !current || document.hidden || loading || writing || dirty || polling || reading) return;
      const id = current, old = revision;
      polling = true;
      try {
        const result = await request(endpoint(id)+"?revision");
        if (selecting || current !== id || revision !== old || loading || writing || dirty || reading) return;
        if (result.revision !== old) {
          if (activeDrag || currentTooltip || document.querySelector(".show,[contenteditable=true],dialog[open]")) {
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

    migrateEl.onclick = async () => {
      if (!editMode) return;
      if (!legacy || revision || dirty || writing || loading || reading) return;
      const n = legacy.floors.reduce((sum,f)=>sum+(f.posList?.length||0),0);
      if (!confirm("Este navegador tiene un mapa anterior con " + legacy.floors.length + " pisos y " + n +
          " POS. ¿Subirlo a " + current + " · " + stores[current] + "? La copia local se conservará.")) return;
      reading=true;controls();
      try {
        state=await readBackup({...legacy,icons:loadPosIconConfig()});
        posIconCfg={...state.icons};
        migrating=true;
      } catch(err) {alert(err.message);return}
      finally {reading=false;controls()}
      syncConfigUIFromState();
      renderFloorTabs();
      renderMap();
      saveState();
    };

    picker.onchange = () => loadStore(picker.value);
    reloadEl.onclick = () => picker.value ? loadStore(picker.value) : location.reload();

    window.addEventListener("beforeunload", e => {
      if (dirty || writing || reading) { e.preventDefault(); e.returnValue = ""; }
    });
    window.addEventListener("online", () => editMode && dirty && !conflict ? saveState() : checkChanges());
    document.addEventListener("visibilitychange",checkChanges);
    setInterval(checkChanges,30000);

    async function initApp() {
      runSelfTests();
      state = defaultState();
      applyMode(false);
      try {
        stores = await request("/api/stores");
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
    initApp();
  
