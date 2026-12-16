// ========== 主应用 ==========
const { createApp, ref, reactive, computed, onMounted, watch } = Vue;

const app = createApp({
  template: window.APP_TEMPLATE,
  setup() {
    // ---------- 视图导航 ----------
    const view = ref('orders');
    const activeMenu = ref('orders');
    const pageTitle = computed(() => ({
      orders: '订单管理', panels: '板件管理', packing: '打捆包装',
      labels: '标签报表', scan: '扫码打包', import: '数据导入',
      preprocess: '料单预处理', settings: '系统设置',
    }[view.value] || '板式家居打包软件'));

    function navigate(index) {
      activeMenu.value = index;
      if (index === 'orders') { view.value = 'orders'; loadOrders(); }
      else if (index === 'scan') { view.value = 'scan'; enterScanView(); }
      else if (index === 'import') { view.value = 'import'; loadTemplates(); }
      else if (index === 'preprocess') { view.value = 'preprocess'; }
      else if (index === 'settings') { view.value = 'settings'; loadSettings(); loadTemplates(); loadSecurity(); loadLogs(); }
    }

    // ---------- 通用 ----------
    function formatDate(d) {
      if (!d) return '';
      return new Date(d).toLocaleString('zh-CN');
    }

    // 通用确认框（替代 ElMessageBox，确保在 file:// 双击环境可靠关闭）
    const confirmState = reactive({ visible: false, title: '提示', message: '', _resolve: null });
    function myConfirm(message, title = '提示') {
      confirmState.message = message;
      confirmState.title = title;
      confirmState.visible = true;
      return new Promise((resolve) => { confirmState._resolve = resolve; });
    }
    function confirmResolve(ok) {
      confirmState.visible = false;
      const r = confirmState._resolve;
      confirmState._resolve = null;
      if (r) r(ok);
    }

    // ---------- 安全（管理密码）----------
    // 管理密码用于敏感操作二次确认：删除订单、彻底删除回收数据、恢复备份、解锁订单、清空日志
    function hashPwd(s) {
      let h = 5381;
      const str = String(s || '');
      for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
      return String(h);
    }

    const pwdDialog = reactive({ visible: false, mode: 'verify', password: '', password2: '', message: '', wrong: false, _resolve: null });

    // 敏感操作前调用：返回 Promise<boolean>，true=密码校验通过；未设密码时首次引导设置
    function askAdminPassword(message) {
      return new Promise((resolve) => {
        DB.get('settings', 'admin_password').then(rec => {
          Object.assign(pwdDialog, {
            visible: true, password: '', password2: '', wrong: false, message,
            mode: rec ? 'verify' : 'setup', _resolve: resolve,
          });
        }).catch(() => resolve(false));
      });
    }
    function cancelPwdDialog() {
      pwdDialog.visible = false;
      const r = pwdDialog._resolve;
      pwdDialog._resolve = null;
      if (r) r(false);
    }
    async function confirmPwdDialog() {
      if (pwdDialog.mode === 'setup') {
        const p1 = pwdDialog.password || '';
        if (p1.length < 4) { msgWarning('密码至少4位'); return; }
        if (p1 !== (pwdDialog.password2 || '')) { msgWarning('两次输入的密码不一致'); return; }
        await DB.put('settings', { key: 'admin_password', value: hashPwd(p1), description: '管理密码哈希' });
        pwdDialog.visible = false;
        const r = pwdDialog._resolve; pwdDialog._resolve = null;
        if (r) r(true);
      } else {
        const rec = await DB.get('settings', 'admin_password');
        if (rec && hashPwd(pwdDialog.password || '') === rec.value) {
          pwdDialog.visible = false;
          const r = pwdDialog._resolve; pwdDialog._resolve = null;
          if (r) r(true);
        } else {
          pwdDialog.wrong = true;
        }
      }
    }

    // ---------- 操作日志 ----------
    async function addLog(action, detail) {
      try {
        let operator = '';
        const s = await DB.get('settings', 'operator_name');
        if (s && s.value) operator = s.value;
        await DB.add('logs', { time: new Date().toISOString(), action, detail: detail || '', operator });
        const all = await DB.getAll('logs');
        if (all.length > 500) {
          all.sort((a, b) => new Date(a.time) - new Date(b.time));
          for (const old of all.slice(0, all.length - 500)) await DB.delete('logs', old.id);
        }
      } catch (e) { /* 日志写入失败不影响主流程 */ }
    }

    // ---------- 回收站 ----------
    const recycleList = ref([]);
    const recycleDialog = reactive({ visible: false });

    async function openRecycle() {
      await loadRecycleList();
      recycleDialog.visible = true;
    }
    async function loadRecycleList() {
      const list = await DB.getAll('recycle');
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000; // 回收站保留30天
      const keep = [], expired = [];
      for (const r of list) (new Date(r.deleted_at).getTime() < cutoff ? expired : keep).push(r);
      for (const r of expired) await DB.delete('recycle', r.id);
      keep.sort((a, b) => new Date(b.deleted_at) - new Date(a.deleted_at));
      recycleList.value = keep;
    }
    async function restoreRecycleRow(row) {
      if (!await myConfirm(`确定恢复订单「${row.order_no || row.order_name}」吗？恢复后订单为未锁定状态。`, '提示')) return;
      try {
        const d = row.data || {};
        // 重新插入并重映射自增 id，避免与现有数据冲突
        const oid = await DB.add('orders', Object.assign({}, d.order, { id: undefined, locked: 0 }));
        const pidMap = {}, bidMap = {};
        for (const p of (d.panels || [])) pidMap[p.id] = await DB.add('panels', Object.assign({}, p, { id: undefined, order_id: oid }));
        for (const b of (d.bundles || [])) bidMap[b.id] = await DB.add('bundles', Object.assign({}, b, { id: undefined, order_id: oid }));
        for (const it of (d.bundle_items || [])) {
          await DB.add('bundle_items', Object.assign({}, it, { id: undefined, bundle_id: bidMap[it.bundle_id], panel_id: pidMap[it.panel_id] }));
        }
        await DB.delete('recycle', row.id);
        await addLog('恢复订单', `${row.order_no || ''} ${row.order_name || ''}`);
        msgSuccess('恢复成功');
        await loadRecycleList();
        loadOrders();
        scheduleAutoBackup(); // 恢复订单后自动备份
      } catch (err) {
        msgError('恢复失败: ' + err.message);
      }
    }
    async function purgeRecycleRow(row) {
      if (!await myConfirm('彻底删除后无法恢复，确定继续吗？', '警告')) return;
      if (!await askAdminPassword(`彻底删除回收站中的「${row.order_no || row.order_name}」`)) return;
      await DB.delete('recycle', row.id);
      await addLog('彻底删除回收数据', `${row.order_no || ''} ${row.order_name || ''}`);
      msgSuccess('已彻底删除');
      await loadRecycleList();
    }

    // 轻量消息提示（替代 ElMessage，纯 setTimeout 控制，保证在 file:// 可靠消失）
    const toasts = ref([]);
    let _toastSeq = 0;
    function showToast(message, type = 'success') {
      const id = ++_toastSeq;
      toasts.value.push({ id, message, type });
      setTimeout(() => {
        toasts.value = toasts.value.filter(t => t.id !== id);
      }, 2500);
    }
    const msgSuccess = (m) => showToast(m, 'success');
    const msgWarning = (m) => showToast(m, 'warning');
    const msgError = (m) => showToast(m, 'error');

    // ---------- 订单 ----------
    const orders = ref([]);
    const orderFilter = reactive({ keyword: '', status: '', type: '' });
    function handleOrderDropdownCommand([cmd, row]) {
      if (cmd === 'more') viewFullOrder(row);
      else if (cmd === 'update') openOrderDialog(row);
      else if (cmd === 'delete') removeOrder(row);
      else if (cmd === 'relock') relockOrder(row);
    }
    const currentOrder = ref({});
    const orderDialog = reactive({ visible: false, id: null, order_no: '', order_name: '', customer: '', designer: '', area: '', remark: '' });

    // 查看完整订单（跨两台电脑合并查看，只读）
    const fullOrderView = reactive({
      visible: false, order_no: '', order_name: '', customer: '', designer: '',
      localPanels: [], otherPanels: [], localBundles: [], otherBundles: [], otherOrderNo: '',
    });

    const filteredOrders = computed(() => {
      let list = orders.value;
      if (orderFilter.keyword) {
        const kw = orderFilter.keyword.toLowerCase();
        list = list.filter(o =>
          (o.order_no || '').toLowerCase().includes(kw) ||
          (o.order_name || '').toLowerCase().includes(kw) ||
          (o.customer || '').toLowerCase().includes(kw)
        );
      }
      if (orderFilter.status) list = list.filter(o => o.status === orderFilter.status);
      if (orderFilter.type) list = list.filter(o => o._type === orderFilter.type);
      return list;
    });

    // 订单管理分页（放在 filteredOrders 之后，避免循环引用）
    const orderPage = reactive({
      currentPage: 1,
      pageSize: parseInt(localStorage.getItem('db.orderPageSize')) || 10,
    });
    const orderPageTotalPages = computed(() => {
      return Math.max(1, Math.ceil(filteredOrders.value.length / orderPage.pageSize));
    });
    const orderPageRows = computed(() => {
      if (orderPage.currentPage > orderPageTotalPages.value) orderPage.currentPage = orderPageTotalPages.value;
      const start = (orderPage.currentPage - 1) * orderPage.pageSize;
      return filteredOrders.value.slice(start, start + orderPage.pageSize);
    });
    watch(() => [orderFilter.keyword, orderFilter.status, orderFilter.type, orderPage.pageSize], () => { orderPage.currentPage = 1; });

    async function loadOrders() {
      let list = await DB.getAll('orders');
      list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      // 状态自动校正：按板件/捆包实时计算（旧版"打包完成"会迁移为"板件打包完成"）
      for (const o of list) {
        const panels = await DB.getByIndex('panels', 'order_id', o.id);
        const bundles = await DB.getByIndex('bundles', 'order_id', o.id);
        const status = calcOrderStatus(panels, bundles.length, o.scan_started === 1);
        // 板件打包完成自动锁定；但用户用密码解锁过（manual_unlock=1）则保持解锁，允许继续修改
        let locked = status === '板件打包完成' ? (o.manual_unlock === 1 ? 0 : 1) : (o.locked || 0);
        if (status !== '板件打包完成' && o.manual_unlock === 1) o.manual_unlock = 0;
        if (o.status !== status || o.locked !== locked) { o.status = status; o.locked = locked; await DB.put('orders', o); }
        // 自动识别订单板件类型：油漆（木皮/混油）/ 免漆 / 混合（同一订单两种都有）
        const mats = panels.map(p => (p.material || '').toLowerCase());
        const hasPaint = mats.some(m => /木皮|混油/.test(m));
        const hasLam = mats.some(m => /免漆/.test(m));
        let type = o.type || '';
        if (mats.length > 0 && !type) {
          if (hasPaint && hasLam) type = '混合';
          else if (hasPaint) type = '油漆';
          else if (hasLam) type = '免漆';
          if (type) { o.type = type; await DB.put('orders', o); }
        }
        o._type = type;
      }
      orders.value = list;
    }

    function openOrderDialog(row) {
      if (row) {
        Object.assign(orderDialog, { visible: true, ...row });
      } else {
        Object.assign(orderDialog, { visible: true, id: null, order_no: '', order_name: '', customer: '', designer: '', area: '', remark: '' });
      }
    }

    async function saveOrder() {
      if (orderDialog.id && orderDialog.locked === 1) {
        msgWarning('该订单板件已打包完成并锁定，不能修改。如需修改请先解锁。');
        return;
      }
      const data = {
        order_no: orderDialog.order_no, order_name: orderDialog.order_name,
        customer: orderDialog.customer, designer: orderDialog.designer,
        area: orderDialog.area, remark: orderDialog.remark,
      };
      if (orderDialog.id) {
        await DB.put('orders', { ...data, id: orderDialog.id, status: orderDialog.status, locked: orderDialog.locked, scan_started: orderDialog.scan_started, created_at: orderDialog.created_at });
        await addLog('修改订单', `${data.order_no || ''} ${data.order_name || ''}`);
      } else {
        await DB.add('orders', { ...data, status: '待打包', created_at: new Date().toISOString() });
        await addLog('新建订单', `${data.order_no || ''} ${data.order_name || ''}`);
      }
      msgSuccess('保存成功');
      orderDialog.visible = false;
      loadOrders();
    }

    // 查看完整订单：选另一台电脑的备份 json，按订单号合并显示两边的板件和捆包（只读，不修改本机数据）
    function viewFullOrder(row) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json';
      input.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          const backup = await readBackupFile(file);
          // 兼容两种数据结构：顶层直接有 orders，或在 data.orders 下
          const otherOrders = backup.orders || (backup.data && backup.data.orders) || [];
          const otherPanelsAll = backup.panels || (backup.data && backup.data.panels) || [];
          const otherBundlesAll = backup.bundles || (backup.data && backup.data.bundles) || [];
          const localNo = (row.order_no || '').trim();
          // 先取本机板件，用于在多个匹配时区分"对方"订单
          const localPanels = await DB.getByIndex('panels', 'order_id', row.id);
          const localBundles = await DB.getByIndex('bundles', 'order_id', row.id);
          // 匹配：先精确订单号；再去掉末尾"油漆/免漆/混油/木皮"后缀比较（同一订单两台电脑分别导入的常见命名）
          const strip = s => String(s || '').replace(/(油漆|免漆|混油|木皮)$/, '').trim();
          const candidates = otherOrders.filter(o => {
            const on = (o.order_no || '').trim();
            return on === localNo || strip(on) === strip(localNo);
          });
          if (candidates.length === 0) {
            msgWarning(`该备份中没有找到与「${row.order_no}」匹配的订单`);
            return;
          }
          // 多个匹配（备份中同一订单号下有油漆+免漆两个子订单）时，
          // 选与本机板件重叠最少的那个 = 另一台电脑的订单
          let match = candidates[0];
          if (candidates.length > 1) {
            const localNos = new Set(localPanels.map(p => (p.panel_no || '') + '|' + (p.barcode || '')));
            let bestOverlap = Infinity;
            for (const c of candidates) {
              const cPanels = otherPanelsAll.filter(p => p.order_id === c.id);
              const overlap = cPanels.filter(p => localNos.has((p.panel_no || '') + '|' + (p.barcode || ''))).length;
              if (overlap < bestOverlap) { bestOverlap = overlap; match = c; }
            }
          }
          const otherPanels = otherPanelsAll.filter(p => p.order_id === match.id);
          const otherBundles = otherBundlesAll.filter(b => b.order_id === match.id);
          Object.assign(fullOrderView, {
            visible: true,
            order_no: row.order_no, order_name: row.order_name,
            customer: row.customer, designer: row.designer,
            localPanels, otherPanels, localBundles, otherBundles,
            otherOrderNo: match.order_no,
          });
        } catch (err) {
          msgError('读取备份失败：' + err.message);
        }
      };
      input.click();
    }

    async function removeOrder(row) {
      const bundles = await DB.getByIndex('bundles', 'order_id', row.id);
      const panels = await DB.getByIndex('panels', 'order_id', row.id);
      const name = row.order_no || row.order_name || '';
      // 任何状态的订单都可以删除（含正在打包/打包完成），但必须先通过管理密码校验；
      // 不知道密码的人（如普通工人）无法删除。整单快照进回收站，30天内可恢复。
      const tip = bundles.length > 0
        ? `订单「${name}」已有 ${bundles.length} 个捆包记录。删除后订单、板件、捆包将全部移入回收站（30天内可恢复），确定继续吗？`
        : `确定删除订单「${name}」吗？所有板件将一并移入回收站（30天内可恢复）。`;
      if (!await myConfirm(tip, '删除订单')) return;
      if (!await askAdminPassword(`删除订单「${name}」（可在回收站30天内恢复）`)) return;
      const items = [];
      for (const b of bundles) items.push(...await DB.getByIndex('bundle_items', 'bundle_id', b.id));
      // 整单快照存入回收站
      await DB.add('recycle', {
        order_id: row.id, order_no: row.order_no, order_name: row.order_name,
        deleted_at: new Date().toISOString(),
        data: { order: row, panels, bundles, bundle_items: items },
      });
      for (const p of panels) {
        const its = await DB.getByIndex('bundle_items', 'panel_id', p.id);
        for (const it of its) await DB.delete('bundle_items', it.id);
        await DB.delete('panels', p.id);
      }
      for (const b of bundles) await DB.delete('bundles', b.id);
      await DB.delete('orders', row.id);
      await addLog('删除订单', `${row.order_no || ''} ${row.order_name || ''}（已移入回收站）`);
      msgSuccess('已移入回收站，30天内可在回收站恢复');
      loadOrders();
      scheduleAutoBackup(); // 删除订单后自动备份
    }

    async function unlockOrder(row) {
      if (!await askAdminPassword(`解锁后可修改/撤销/删除订单「${row.order_no || row.order_name}」的数据`)) return;
      const o = await DB.get('orders', row.id);
      if (!o) return;
      o.locked = 0;
      o.manual_unlock = 1; // 标记"已人工解锁"，避免状态重算时又被自动锁上
      await DB.put('orders', o);
      await addLog('解锁订单', `${row.order_no || ''} ${row.order_name || ''}`);
      msgSuccess('已解锁，可正常修改；改完后可点「重新锁定」恢复保护');
      loadOrders();
    }

    // 修改完成后手动恢复锁定（无需密码，锁定是加强保护的常规操作）
    async function relockOrder(row) {
      if (!await myConfirm(`确定重新锁定订单「${row.order_no || row.order_name}」吗？锁定后将不能修改板件和捆包。`, '重新锁定')) return;
      const o = await DB.get('orders', row.id);
      if (!o) return;
      o.locked = 1;
      o.manual_unlock = 0;
      await DB.put('orders', o);
      await addLog('锁定订单', `${row.order_no || ''} ${row.order_name || ''}`);
      msgSuccess('已重新锁定');
      loadOrders();
    }

    // ---------- 五金状态（独立于板件，单独确认/单独锁定）----------
    // 未完成时点击：确认后标记"五金打包完成"
    // 已完成时点击：需系统密码才能撤销/修改
    async function toggleHardwareDone(row) {
      const done = row.hardware_status === '五金打包完成';
      const name = row.order_no || row.order_name || '';
      if (done) {
        if (!await askAdminPassword(`修改订单「${name}」的五金打包状态（需系统密码）`)) return;
        if (!await myConfirm(`确定把「${name}」的五金状态改回「未完成」吗？`, '修改五金状态')) return;
        const o = await DB.get('orders', row.id);
        if (!o) return;
        o.hardware_status = '';
        o.hardware_done_at = '';
        await DB.put('orders', o);
        await addLog('五金状态', `${name} 改回未完成`);
        msgSuccess('五金状态已改回「未完成」');
      } else {
        if (!await myConfirm(`确认订单「${name}」的五金配件已打包完成吗？\n确认后该状态如需修改就必须输入系统密码。`, '五金打包完成')) return;
        const o = await DB.get('orders', row.id);
        if (!o) return;
        o.hardware_status = '五金打包完成';
        o.hardware_done_at = new Date().toISOString();
        await DB.put('orders', o);
        await addLog('五金状态', `${name} 五金打包完成`);
        msgSuccess('五金状态已标记为「五金打包完成」');
      }
      loadOrders();
      scheduleAutoBackup();
    }

    // ---------- 打包备注（给车间打包的人看，不受锁定限制，随时可写）----------
    const packRemarkDialog = reactive({ visible: false, id: null, order_no: '', order_name: '', text: '' });
    function openPackRemarkDialog(row) {
      Object.assign(packRemarkDialog, {
        visible: true, id: row.id, order_no: row.order_no || '', order_name: row.order_name || '',
        text: row.packing_remark || '',
      });
    }
    async function savePackRemark() {
      const o = await DB.get('orders', packRemarkDialog.id);
      if (!o) return;
      o.packing_remark = (packRemarkDialog.text || '').trim();
      await DB.put('orders', o);
      await addLog('打包备注', `${o.order_no || ''} ${o.order_name || ''}：${o.packing_remark || '（清空）'}`);
      packRemarkDialog.visible = false;
      msgSuccess('打包备注已保存');
      loadOrders();
      scheduleAutoBackup();
    }

    // ---------- 板件 ----------
    const panels = ref([]);
    const panelDialog = reactive({ visible: false, id: null, panel_no: '', panel_name: '', area: '', length: 0, width: 0, thickness: 0, material: '', color: '', quantity: 1, barcode: '', process_note: '' });

    async function loadPanels() {
      panels.value = await DB.getByIndex('panels', 'order_id', currentOrder.value.id);
    }

    function openPanelDialog(row) {
      if (row) {
        Object.assign(panelDialog, { visible: true, ...row });
      } else {
        Object.assign(panelDialog, { visible: true, id: null, panel_no: '', panel_name: '', area: '', length: 0, width: 0, thickness: 0, material: '', color: '', quantity: 1, barcode: '', process_note: '' });
      }
    }

    async function savePanel() {
      if (currentOrder.value && currentOrder.value.locked === 1) {
        msgWarning('该订单板件已打包完成并锁定，不能修改板件。如需修改请先解锁。');
        return;
      }
      const data = {
        panel_no: panelDialog.panel_no, panel_name: panelDialog.panel_name,
        area: panelDialog.area || '',
        length: panelDialog.length, width: panelDialog.width, thickness: panelDialog.thickness,
        material: panelDialog.material, color: panelDialog.color, quantity: panelDialog.quantity,
        barcode: panelDialog.barcode, process_note: panelDialog.process_note,
      };
      if (panelDialog.id) {
        const existing = await DB.get('panels', panelDialog.id) || {};
        const patch = { ...data, id: panelDialog.id, order_id: currentOrder.value.id, status: panelDialog.status };
        for (let i = 1; i <= 20; i++) { const f = 'd' + i; patch[f] = existing[f] || ''; }
        await DB.put('panels', patch);
      } else {
        const patch = { ...data, order_id: currentOrder.value.id, status: '待打包' };
        for (let i = 1; i <= 20; i++) patch['d' + i] = '';
        await DB.add('panels', patch);
      }
      msgSuccess('保存成功');
      panelDialog.visible = false;
      await addLog(panelDialog.id ? '修改板件' : '添加板件', `${data.panel_no || ''} ${data.panel_name || ''}`);
      if (view.value === 'panels') loadPanels();
      if (view.value === 'packing') loadPackingData();
    }

    async function removePanel(row) {
      if (currentOrder.value && currentOrder.value.locked === 1) {
        msgWarning('该订单板件已打包完成并锁定，不能删除板件。如需修改请先解锁。');
        return;
      }
      const used = await DB.getByIndex('bundle_items', 'panel_id', row.id);
      if (used.length > 0) {
        msgWarning('该板件已加入捆包，不能删除。请先撤销所在捆包。');
        return;
      }
      if (!await myConfirm(`确定删除板件 "${row.panel_name}" 吗？`, '提示')) return;
      await DB.delete('panels', row.id);
      await addLog('删除板件', `${row.panel_no || ''} ${row.panel_name || ''}`);
      msgSuccess('删除成功');
      loadPanels();
    }

    // ---------- 打捆 ----------
    const bundles = ref([]);
    const bundleItemsMap = reactive({});
    const panelMap = reactive({});
    const selectedPanels = ref([]);
    const packingMaxLayers = ref(3);
    const manualBundleDialog = reactive({ visible: false, bundleNo: '', packer: '' });
    const editBundleDialog = reactive({ visible: false, bundle: null, items: [], bundleSearch: '', pendingSearch: '' });

    const pendingPanels = computed(() => panels.value.filter(p => p.status === '待打包'));
    // 板件管理页筛选
    const panelFilter = ref('');
    const panelFilterField = ref('all'); // all/area/panel_no/panel_name/material/color/barcode/d1~d4
    const panelStatusFilter = ref(''); // ''/待打包/已打包
    const panelFilterFields = ['area', 'panel_no', 'panel_name', 'material', 'color', 'barcode', 'd1', 'd2', 'd3', 'd4'];
    const filteredPanels = computed(() => {
      let list = panels.value;
      if (panelStatusFilter.value) list = list.filter(p => p.status === panelStatusFilter.value);
      if (panelFilter.value) {
        const kw = panelFilter.value.trim().toLowerCase();
        const hit = p => f => String(p[f] || '').toLowerCase().includes(kw);
        if (panelFilterField.value && panelFilterField.value !== 'all') {
          list = list.filter(p => hit(p)(panelFilterField.value));
        } else {
          list = list.filter(p => panelFilterFields.some(hit(p)));
        }
      }
      return list;
    });
    // 大数据量渲染上限：板件/打包/标签页与扫码页共享数据，成捆刷新时若全量渲染（数百行）会卡顿数十秒。
    // 列表只渲染一部分，完整数据仍可正常导出/打印/统计。
    const panelsShown = computed(() => filteredPanels.value.slice(0, 200));
    const pendingShown = computed(() => pendingPanels.value.slice(0, 200));
    const packingRecentBundles = computed(() => bundles.value.slice(-50));
    // 标签报表页筛选
    const labelFilter = ref(''); // 按捆号/打包人关键字筛选
    const filteredLabelBundles = computed(() => {
      if (!labelFilter.value) return bundles.value;
      const kw = labelFilter.value.trim().toLowerCase();
      return bundles.value.filter(b =>
        String(b.bundle_no || '').toLowerCase().includes(kw) ||
        String(b.packer || '').toLowerCase().includes(kw)
      );
    });
    const labelsShownBundles = computed(() => filteredLabelBundles.value.slice(0, 500));

    // 原地合并：保持数组与对象引用稳定，只更新变化的字段。
    // 替换整个数组会导致所有引用该数据的表格整表重渲染（大订单时卡顿数秒），原地合并只更新变化的单元格。
    function mergeIntoReactive(refArr, freshList) {
      const oldById = {};
      refArr.value.forEach(x => { oldById[x.id] = x; });
      for (const f of freshList) {
        const o = oldById[f.id];
        if (o) { Object.assign(o, f); delete oldById[f.id]; }
        else refArr.value.push(f);
      }
      for (const stale of Object.values(oldById)) {
        const i = refArr.value.indexOf(stale);
        if (i >= 0) refArr.value.splice(i, 1);
      }
    }

    // panelMap 增量维护（避免全量 delete + rebuild 触发大范围响应式更新）
    function syncPanelMap(list) {
      const valid = new Set(list.map(p => p.id));
      Object.keys(panelMap).forEach(k => { if (!valid.has(Number(k))) delete panelMap[k]; });
      for (const p of list) if (!(p.id in panelMap)) panelMap[p.id] = p;
    }

    async function loadPackingData() {
      const freshPanels = await DB.getByIndex('panels', 'order_id', currentOrder.value.id);
      const freshBundles = await DB.getByIndex('bundles', 'order_id', currentOrder.value.id);
      mergeIntoReactive(panels, freshPanels);
      mergeIntoReactive(bundles, freshBundles);
      syncPanelMap(panels.value);
      await groupItemsByBundle(bundles.value);
      const settings = await DB.getAll('settings');
      const ml = settings.find(s => s.key === 'max_layers');
      if (ml) packingMaxLayers.value = parseInt(ml.value);
    }

    // 根据板件/捆包实时计算订单状态：待打包 → 正在打包 → 板件打包完成
    // scanStarted：扫码作业已开始（扫了板件但还没成捆也算正在打包）
    // 注：五金是否完成是独立维度，不在本函数里
    function calcOrderStatus(panels, bundleCount, scanStarted) {
      if (!panels || panels.length === 0) return '待打包';
      const remaining = panels.filter(p => p.status === '待打包').length;
      if (remaining === 0) return '板件打包完成';
      return (bundleCount > 0 || scanStarted) ? '正在打包' : '待打包';
    }

    async function updateOrderStatus(orderId) {
      const panels = await DB.getByIndex('panels', 'order_id', orderId);
      const bundles = await DB.getByIndex('bundles', 'order_id', orderId);
      const order = await DB.get('orders', orderId);
      if (!order) return;
      const scanning = scanOrderId.value === orderId && scanEntries.value.length > 0; // 该订单正在扫码作业
      if (bundles.length === 0 && !scanning) order.scan_started = 0; // 没有捆包且不在扫码，清除标记
      order.status = calcOrderStatus(panels, bundles.length, order.scan_started === 1 || scanning);
      // 板件打包完成自动锁定，保护清单数据；若用户已用密码解锁（manual_unlock=1）则不重复锁，允许继续修改
      if (order.status === '板件打包完成') {
        order.scan_started = 0;
        if (order.manual_unlock !== 1) order.locked = 1;
      } else {
        order.manual_unlock = 0; // 状态回退到未完成，解除"已解锁"标记，恢复正常自动锁定
      }
      await DB.put('orders', order);
    }

    // 扫码开始：立即把订单标记为"正在打包"（写库 + 同步本地列表，状态列实时可见）
    async function markScanStarted(orderId) {
      const ord = orders.value.find(o => o.id === orderId);
      if (ord && ord.status === '待打包') {
        ord.scan_started = 1;
        ord.status = '正在打包';
      }
      const rec = await DB.get('orders', orderId);
      if (rec && rec.status === '待打包') {
        rec.scan_started = 1;
        rec.status = '正在打包';
        await DB.put('orders', rec);
      }
    }

    // 扫码 entries 清空且没有捆包时，订单回到"待打包"
    async function resetScanStatusIfIdle() {
      if (!scanOrderId.value) return;
      const bList = await DB.getByIndex('bundles', 'order_id', scanOrderId.value);
      if (bList.length > 0) return;
      const o = await DB.get('orders', scanOrderId.value);
      if (!o || o.locked === 1) return;
      o.scan_started = 0;
      const pList = await DB.getByIndex('panels', 'order_id', scanOrderId.value);
      o.status = calcOrderStatus(pList, 0, false);
      await DB.put('orders', o);
      const local = orders.value.find(x => x.id === o.id);
      if (local) { local.scan_started = 0; local.status = o.status; }
    }

    async function createBundle(panelIds, bundleNo, packer) {
      if (currentOrder.value && currentOrder.value.locked === 1) {
        msgWarning('该订单板件已打包完成并锁定，不能打捆。如需修改请先解锁。');
        return;
      }
      const groupPanels = panelIds.map(id => panels.value.find(p => p.id === id)).filter(Boolean);
      if (groupPanels.length === 0) return;
      const [length, width, height, count] = calcBundleDimensions(groupPanels);
      const [cbL, cbW] = calcCardboardSize(length, width, height);
      const existing = await DB.getByIndex('bundles', 'order_id', currentOrder.value.id);
      let no = bundleNo;
      if (!no) {
        let max = 0;
        for (const b of existing) {
          const m = /^B(\d+)$/.exec(b.bundle_no || '');
          if (m) max = Math.max(max, parseInt(m[1], 10));
        }
        no = `B${String(max + 1).padStart(3, '0')}`;
      }
      const bundleId = await DB.add('bundles', {
        order_id: currentOrder.value.id, bundle_no: no, length, width, height,
        panel_count: count, cardboard_length: cbL, cardboard_width: cbW,
        packed_at: new Date().toISOString(), packer: packer || '手动',
      });
      for (const p of groupPanels) {
        await DB.add('bundle_items', { bundle_id: bundleId, panel_id: p.id, quantity: p.quantity });
        p.status = '已打包';
        await DB.put('panels', p);
      }
      await updateOrderStatus(currentOrder.value.id);
      await addLog('打捆', `${no}（${count}块，${packer || '手动'}）`);
    }

    async function doAutoBundle() {
      if (pendingPanels.value.length === 0) {
        msgWarning('没有待打包的板件');
        return;
      }
      const groups = autoBundlePanels(pendingPanels.value, packingMaxLayers.value);
      for (const g of groups) {
        await createBundle(g.map(p => p.id), null, '自动');
      }
      // 自动打捆时编号要连续，createBundle每次重新计数，需要修正
      msgSuccess(`成功创建 ${groups.length} 捆`);
      await loadPackingData();
      loadOrders();
      scheduleAutoBackup(); // 自动打捆后自动备份
    }

    function openManualBundle() {
      if (selectedPanels.value.length === 0) {
        msgWarning('请先勾选要打捆的板件');
        return;
      }
      manualBundleDialog.bundleNo = '';
      manualBundleDialog.packer = '';
      manualBundleDialog.visible = true;
    }

    async function doManualBundle() {
      await createBundle(selectedPanels.value.map(p => p.id), manualBundleDialog.bundleNo, manualBundleDialog.packer);
      msgSuccess('打捆成功');
      manualBundleDialog.visible = false;
      selectedPanels.value = [];
      await loadPackingData();
      loadOrders();
      scheduleAutoBackup(); // 手动打捆后自动备份
    }

    async function removeBundle(bundle) {
      if (currentOrder.value && currentOrder.value.locked === 1) {
        msgWarning('该订单板件已打包完成并锁定，不能撤销捆包。如需修改请先解锁。');
        return;
      }
      if (!await myConfirm(`确定删除捆包 "${bundle.bundle_no}" 吗？板件将恢复为待打包状态。`, '提示')) return;
      const items = await DB.getByIndex('bundle_items', 'bundle_id', bundle.id);
      for (const it of items) {
        const p = await DB.get('panels', it.panel_id);
        if (p) {
          p.status = '待打包';
          if (it.partial) p.quantity = (p.quantity || 0) + (it.quantity || 0); // 扫码时只打了部分数量，补回
          await DB.put('panels', p);
        }
        await DB.delete('bundle_items', it.id);
      }
      await DB.delete('bundles', bundle.id);
      await updateOrderStatus(currentOrder.value.id);
      await addLog('撤销捆包', `${bundle.bundle_no}（${bundle.panel_count}块）`);
      msgSuccess('删除成功');
      if (view.value === 'packing') await loadPackingData();
      if (view.value === 'labels') loadLabelsData();
      if (view.value === 'scan') await loadScanData();
      await loadOrders();
      scheduleAutoBackup(); // 撤销捆包后自动备份
    }

    // ---------- 编辑捆包（拆包加板/减板，捆号保持不变） ----------
    async function refreshEditDialogItems() {
      const bundle = editBundleDialog.bundle;
      if (!bundle) return;
      const items = await DB.getByIndex('bundle_items', 'bundle_id', bundle.id);
      editBundleDialog.items = items.map(it => ({
        id: it.id, panel_id: it.panel_id, quantity: it.quantity, partial: it.partial,
        panel: panelMap[it.panel_id] || {},
      }));
    }

    async function recalcEditedBundle(bundle) {
      const items = await DB.getByIndex('bundle_items', 'bundle_id', bundle.id);
      let length = 0, width = 0, height = 0, total = 0;
      for (const it of items) {
        const p = await DB.get('panels', it.panel_id);
        if (!p) continue;
        const q = it.quantity || 1;
        length = Math.max(length, p.length || 0);
        width = Math.max(width, p.width || 0);
        height += (p.thickness || 0) * q;
        total += q;
      }
      const [cbL, cbW] = calcCardboardSize(length, width, height);
      const fresh = await DB.get('bundles', bundle.id);
      fresh.length = Math.round(length * 10) / 10;
      fresh.width = Math.round(width * 10) / 10;
      fresh.height = Math.round(height * 10) / 10;
      fresh.panel_count = total;
      fresh.cardboard_length = cbL;
      fresh.cardboard_width = cbW;
      await DB.put('bundles', fresh);
      // 原地合并回 bundles 列表里的对象，保持界面引用稳定
      Object.assign(bundle, fresh);
    }

    function openEditBundle(bundle) {
      if (currentOrder.value && currentOrder.value.locked === 1) {
        msgWarning('该订单板件已打包完成并锁定，不能编辑捆包。如需修改请先解锁。');
        return;
      }
      editBundleDialog.bundle = bundle;
      editBundleDialog.items = [];
      editBundleDialog.bundleSearch = '';
      editBundleDialog.pendingSearch = '';
      editBundleDialog.visible = true;
      refreshEditDialogItems();
    }

    // 编辑捆包弹窗两张表的过滤（按编号/名称/高/宽/厚/条码/D1~D4 任意匹配）
    const editBundleSearchFields = ['panel_no', 'panel_name', 'length', 'width', 'thickness', 'barcode', 'd1', 'd2', 'd3', 'd4'];
    function editPanelHit(p, kw) {
      const k = kw.trim().toLowerCase();
      if (!k) return true;
      return editBundleSearchFields.some(f => String(p[f] || '').toLowerCase().includes(k));
    }
    const editBundleItemsShown = computed(() => {
      const kw = editBundleDialog.bundleSearch || '';
      if (!kw.trim()) return editBundleDialog.items;
      return editBundleDialog.items.filter(it => editPanelHit(it.panel || {}, kw));
    });
    const editBundlePendingShown = computed(() => {
      const kw = editBundleDialog.pendingSearch || '';
      if (!kw.trim()) return pendingShown.value;
      return pendingPanels.value.filter(p => editPanelHit(p, kw)).slice(0, 200);
    });

    async function removeBundleItem(item) {
      const bundle = editBundleDialog.bundle;
      const all = await DB.getByIndex('bundle_items', 'bundle_id', bundle.id);
      if (all.length <= 1) {
        msgWarning('本捆只剩最后一块板件。如需整捆撤销请关闭窗口后用"撤销"按钮。');
        return;
      }
      await DB.delete('bundle_items', item.id);
      const p = await DB.get('panels', item.panel_id);
      if (p) {
        p.status = '待打包';
        if (item.partial) p.quantity = (p.quantity || 0) + (item.quantity || 0); // 扫码时只打了部分数量，补回
        await DB.put('panels', p);
      }
      await addLog('捆包移板', `${bundle.bundle_no} 移出 ${p ? (p.panel_no || p.panel_name || '') : item.panel_id}`);
      await recalcEditedBundle(bundle);
      await refreshEditDialogItems();
      msgSuccess('已移出，板件回到待打包');
      loadPackingData();
      loadOrders();
      scheduleAutoBackup(); // 编辑捆包后自动备份
    }

    async function addPanelToBundle(panel) {
      const bundle = editBundleDialog.bundle;
      if (!panel || panel.status !== '待打包') return;
      await DB.add('bundle_items', { bundle_id: bundle.id, panel_id: panel.id, quantity: panel.quantity || 1 });
      const p = await DB.get('panels', panel.id);
      p.status = '已打包';
      await DB.put('panels', p);
      await addLog('捆包加板', `${bundle.bundle_no} 加入 ${p.panel_no || p.panel_name || ''}（${p.quantity || 1}件）`);
      await recalcEditedBundle(bundle);
      await refreshEditDialogItems();
      msgSuccess('已加入本捆');
      loadPackingData();
      loadOrders();
      scheduleAutoBackup(); // 编辑捆包后自动备份
    }

    // ---------- 标签 ----------
    const orderSummary = ref(null);
    const labelDetail = reactive({ visible: false, data: null });

    async function loadLabelsData() {
      const freshPanels = await DB.getByIndex('panels', 'order_id', currentOrder.value.id);
      const freshBundles = await DB.getByIndex('bundles', 'order_id', currentOrder.value.id);
      mergeIntoReactive(panels, freshPanels);
      mergeIntoReactive(bundles, freshBundles);
      syncPanelMap(panels.value);
      await groupItemsByBundle(bundles.value);
      // 汇总
      const totalPanels = bundles.value.reduce((s, b) => s + b.panel_count, 0);
      const totalArea = bundles.value.reduce((s, b) => s + (b.cardboard_length || 0) * (b.cardboard_width || 0), 0);
      const packedPanelCount = panels.value.filter(p => p.status === '已打包').length;
      const totalPanelCount = panels.value.length;
      const packers = [...new Set(bundles.value.map(b => b.packer).filter(Boolean))];
      orderSummary.value = {
        order_no: currentOrder.value.order_no, order_name: currentOrder.value.order_name,
        customer: currentOrder.value.customer, designer: currentOrder.value.designer,
        area: currentOrder.value.area, bundle_count: bundles.value.length,
        total_panels: totalPanels, total_cardboard_area: Math.round(totalArea / 1000000 * 1000) / 1000,
        packed_panels: packedPanelCount, all_panels: totalPanelCount,
        pack_progress: totalPanelCount > 0 ? Math.round(packedPanelCount / totalPanelCount * 100) : 0,
        packers: packers.join('、') || '—',
      };
    }

    function buildLabelData(bundle) {
      const items = bundleItemsMap[bundle.id] || [];
      return {
        order_no: currentOrder.value.order_no, order_name: currentOrder.value.order_name,
        customer: currentOrder.value.customer, designer: currentOrder.value.designer,
        area: currentOrder.value.area, bundle_no: bundle.bundle_no,
        length: bundle.length, width: bundle.width, height: bundle.height,
        panel_count: bundle.panel_count, cardboard_length: bundle.cardboard_length,
        cardboard_width: bundle.cardboard_width, packer: bundle.packer,
        packed_at: bundle.packed_at ? new Date(bundle.packed_at).toLocaleString('zh-CN') : '',
        panels: items.map(it => {
          const p = panelMap[it.panel_id] || {};
          return { area: p.area, panel_name: p.panel_name, length: p.length, width: p.width, thickness: p.thickness, quantity: it.quantity, barcode: p.barcode };
        }),
      };
    }

    function viewLabel(bundle) {
      labelDetail.data = buildLabelData(bundle);
      labelDetail.visible = true;
    }

    function printLabel(bundle) {
      const data = buildLabelData(bundle);
      // 捆的顺序号：以当前订单捆包列表中的位置为准，兜底用捆号 B001 的数字
      const bIdx = bundles.value.findIndex(b => b.id === bundle.id);
      const packNo = bIdx >= 0 ? bIdx + 1 : (parseInt(String(bundle.bundle_no || '').replace(/\D/g, '')) || 1);
      // 标签物理尺寸（mm），以 100mm 为基准等比缩放字号
      const W = parseInt(labelWidthMm.value) || 100;
      const H = parseInt(labelHeightMm.value) || 100;
      const f = Math.min(W, H) / 100;
      const pad = (3 * f).toFixed(1);
      const titleFs = (6 * f).toFixed(1);
      const rowFs = (3.4 * f).toFixed(1);
      const tblFs = (2.7 * f).toFixed(1);
      const cellPad = (0.6 * f).toFixed(1);
      // 传给打印窗口的数据（标题不再加"续 x/y"，节省标题空间；续页只在小包数行用小字标"明细 x/y"）
      const payload = JSON.stringify({
        W, H, pad, titleFs, rowFs, tblFs, cellPad, f,
        title: `${data.bundle_no} ${data.order_name || ''}`,
        orderNo: data.order_no || '', customer: data.customer || '',
        packNo, panelCount: data.panel_count || data.panels.length,
        panels: data.panels.map(p => ({
          area: p.area || '', name: p.panel_name || '',
          size: `${p.length}×${p.width}×${p.thickness}`,
          qty: p.quantity, barcode: p.barcode || '',
        })),
      }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
      const w = window.open('', '_blank');
      w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>标签 ${data.bundle_no}</title>
      <style>
        @page { size: ${W}mm ${H}mm; margin: 0; }
        * { box-sizing: border-box; }
        html,body{margin:0;padding:0;}
        body{font-family:"Microsoft YaHei",Arial;}
        .measure{position:absolute;left:-9999px;top:0;}
        .label{width:${W}mm;height:${H}mm;border:0.4mm solid #000;padding:${pad}mm;display:flex;flex-direction:column;overflow:hidden;page-break-after:always;break-after:page;}
        .label-auto{width:${W}mm;border:0.4mm solid #000;padding:${pad}mm;display:flex;flex-direction:column;}
        .label.last{page-break-after:auto;break-after:auto;}
        .title{font-size:${titleFs}mm;font-weight:bold;text-align:center;border-bottom:0.4mm solid #000;padding-bottom:${(1.2 * f).toFixed(1)}mm;margin-bottom:${(1.2 * f).toFixed(1)}mm;word-break:break-all;}
        .body{flex:1;display:flex;flex-direction:column;}
        .row{font-size:${rowFs}mm;line-height:1.4;margin:${(0.7 * f).toFixed(1)}mm 0;word-break:break-all;} .row b{display:inline-block;}
        table{width:100%;border-collapse:collapse;margin-top:${(1 * f).toFixed(1)}mm;font-size:${tblFs}mm;table-layout:fixed;}
        th,td{border:0.3mm solid #000;padding:${cellPad}mm;text-align:left;word-break:break-all;overflow:hidden;}
        th{background:#f0f0f0;}
      </style></head><body>
      <div id="measure" class="measure">
        <div class="label" id="probe"><div class="body"></div></div>
        <div class="label-auto" id="mMulti">
          <div class="title" id="tMulti"></div>
          <div class="body">
            <div class="row"><b>订单号:</b><span id="oMulti"></span></div>
            <div class="row"><b>包数:</b>第99包　板件：999件　明细 9/9</div>
            <table><thead><tr><th style="width:18%">区域</th><th style="width:30%">名称</th><th style="width:26%">尺寸</th><th style="width:8%">数</th><th style="width:18%">条码</th></tr></thead><tbody id="bMulti"></tbody></table>
          </div>
        </div>
        <div class="label-auto" id="mSingle">
          <div class="title" id="tSingle"></div>
          <div class="body">
            <div class="row"><b>订单号:</b><span id="oSingle"></span></div>
            <div class="row"><b>客户:</b><span id="cSingle"></span></div>
            <div class="row"><b>包数:</b>第99包　板件：999件</div>
            <table><thead><tr><th style="width:18%">区域</th><th style="width:30%">名称</th><th style="width:26%">尺寸</th><th style="width:8%">数</th><th style="width:18%">条码</th></tr></thead><tbody id="bSingle"></tbody></table>
          </div>
        </div>
      </div>
      <div id="out"></div>
      <script>
      window.__D__ = ${payload};
      function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
      function rowHtml(p){return '<tr><td>'+esc(p.area)+'</td><td>'+esc(p.name)+'</td><td>'+esc(p.size)+'</td><td>'+esc(p.qty)+'</td><td>'+esc(p.barcode)+'</td></tr>';}
      function run(){
        var D = window.__D__;
        var allRows = D.panels.map(rowHtml).join('');
        document.getElementById('tMulti').textContent = D.title;
        document.getElementById('tSingle').textContent = D.title;
        document.getElementById('oMulti').textContent = D.orderNo;
        document.getElementById('oSingle').textContent = D.orderNo;
        document.getElementById('cSingle').textContent = D.customer;
        // 行高：在自适应高度容器里渲染全部行，取最高一行
        document.getElementById('bMulti').innerHTML = allRows;
        var trs = document.getElementById('bMulti').querySelectorAll('tr');
        var maxRow = 1;
        for (var i=0;i<trs.length;i++){ var h=trs[i].offsetHeight; if(h>maxRow)maxRow=h; }
        var safety = Math.ceil(2*96/25.4); // 2mm 安全余量
        // 固定部分：空 tbody 时自适应容器的真实高度（thead+信息行+标题+内边距）
        document.getElementById('bMulti').innerHTML = '';
        document.getElementById('bSingle').innerHTML = '';
        var Hpx = document.getElementById('probe').clientHeight;
        var fixedMulti = document.getElementById('mMulti').offsetHeight;
        var fixedSingle = document.getElementById('mSingle').offsetHeight;
        var perMulti = Math.max(1, Math.floor((Hpx - fixedMulti - safety) / maxRow));
        var perSingle = Math.max(1, Math.floor((Hpx - fixedSingle - safety) / maxRow));
        var N = D.panels.length;
        var pages, per;
        if (N <= perSingle) { pages = 1; per = N; }
        else { per = perMulti; pages = Math.ceil(N / per); }
        var head = '<thead><tr><th style="width:18%">区域</th><th style="width:30%">名称</th><th style="width:26%">尺寸</th><th style="width:8%">数</th><th style="width:18%">条码</th></tr></thead>';
        var html = '';
        for (var pi=0; pi<pages; pi++){
          var slice = D.panels.slice(pi*per, pi*per+per);
          var info = '<div class="row"><b>订单号:</b>'+esc(D.orderNo)+'</div>';
          if (pages===1 && D.customer) info += '<div class="row"><b>客户:</b>'+esc(D.customer)+'</div>';
          info += '<div class="row"><b>包数:</b>第'+D.packNo+'包　板件：'+D.panelCount+'件'+(pages>1?'　明细 '+(pi+1)+'/'+pages:'')+'</div>';
          html += '<div class="label'+(pi===pages-1?' last':'')+'"><div class="title">'+esc(D.title)+'</div><div class="body">'+info+'<table>'+head+'<tbody>'+slice.map(rowHtml).join('')+'</tbody></table></div></div>';
        }
        document.getElementById('measure').style.display = 'none';
        document.getElementById('out').innerHTML = html;
        setTimeout(function(){ window.print(); }, 150);
      }
      window.onload = function(){ setTimeout(run, 50); };
      <\/script>
      </body></html>`);
      w.document.close();
    }

    // 批量打印全部捆包标签：所有捆包渲染到同一个打印窗口，一次出纸
    function printAllLabels() {
      if (bundles.value.length === 0) { msgWarning('该订单暂无捆包'); return; }
      const W = parseInt(labelWidthMm.value) || 100;
      const H = parseInt(labelHeightMm.value) || 100;
      const f = Math.min(W, H) / 100;
      const pad = (3 * f).toFixed(1);
      const titleFs = (6 * f).toFixed(1);
      const rowFs = (3.4 * f).toFixed(1);
      const tblFs = (2.7 * f).toFixed(1);
      const cellPad = (0.6 * f).toFixed(1);
      // 构建所有捆包的数据
      const list = bundles.value.map((b, idx) => {
        const data = buildLabelData(b);
        return {
          title: `${data.bundle_no} ${data.order_name || ''}`,
          orderNo: data.order_no || '', customer: data.customer || '',
          packNo: idx + 1, panelCount: data.panel_count || data.panels.length,
          panels: data.panels.map(p => ({
            area: p.area || '', name: p.panel_name || '',
            size: `${p.length}×${p.width}×${p.thickness}`,
            qty: p.quantity, barcode: p.barcode || '',
          })),
        };
      });
      const payload = JSON.stringify({ W, H, pad, titleFs, rowFs, tblFs, cellPad, f, list })
        .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
      const w = window.open('', '_blank');
      if (!w) { msgError('浏览器拦截了打印窗口，请允许本站弹出窗口后重试'); return; }
      w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>全部标签（${list.length} 捆）</title>
      <style>
        @page { size: ${W}mm ${H}mm; margin: 0; }
        * { box-sizing: border-box; }
        html,body{margin:0;padding:0;}
        body{font-family:"Microsoft YaHei",Arial;}
        .measure{position:absolute;left:-9999px;top:0;}
        .label{width:${W}mm;height:${H}mm;border:0.4mm solid #000;padding:${pad}mm;display:flex;flex-direction:column;overflow:hidden;page-break-after:always;break-after:page;}
        .label-auto{width:${W}mm;border:0.4mm solid #000;padding:${pad}mm;display:flex;flex-direction:column;}
        .label.last{page-break-after:auto;break-after:auto;}
        .title{font-size:${titleFs}mm;font-weight:bold;text-align:center;border-bottom:0.4mm solid #000;padding-bottom:${(1.2 * f).toFixed(1)}mm;margin-bottom:${(1.2 * f).toFixed(1)}mm;word-break:break-all;}
        .body{flex:1;display:flex;flex-direction:column;}
        .row{font-size:${rowFs}mm;line-height:1.4;margin:${(0.7 * f).toFixed(1)}mm 0;word-break:break-all;} .row b{display:inline-block;}
        table{width:100%;border-collapse:collapse;margin-top:${(1 * f).toFixed(1)}mm;font-size:${tblFs}mm;table-layout:fixed;}
        th,td{border:0.3mm solid #000;padding:${cellPad}mm;text-align:left;word-break:break-all;overflow:hidden;}
        th{background:#f0f0f0;}
      </style></head><body>
      <div id="measure" class="measure">
        <div class="label" id="probe"><div class="body"></div></div>
        <div class="label-auto" id="mMulti">
          <div class="title" id="tMulti">X</div>
          <div class="body">
            <div class="row"><b>订单号:</b><span id="oMulti">X</span></div>
            <div class="row"><b>包数:</b>第99包　板件：999件　明细 9/9</div>
            <table><thead><tr><th style="width:18%">区域</th><th style="width:30%">名称</th><th style="width:26%">尺寸</th><th style="width:8%">数</th><th style="width:18%">条码</th></tr></thead><tbody id="bMulti"></tbody></table>
          </div>
        </div>
        <div class="label-auto" id="mSingle">
          <div class="title" id="tSingle">X</div>
          <div class="body">
            <div class="row"><b>订单号:</b><span id="oSingle">X</span></div>
            <div class="row"><b>客户:</b><span id="cSingle">X</span></div>
            <div class="row"><b>包数:</b>第99包　板件：999件</div>
            <table><thead><tr><th style="width:18%">区域</th><th style="width:30%">名称</th><th style="width:26%">尺寸</th><th style="width:8%">数</th><th style="width:18%">条码</th></tr></thead><tbody id="bSingle"></tbody></table>
          </div>
        </div>
      </div>
      <div id="out"></div>
      <script>
      window.__D__ = ${payload};
      function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
      function rowHtml(p){return '<tr><td>'+esc(p.area)+'</td><td>'+esc(p.name)+'</td><td>'+esc(p.size)+'</td><td>'+esc(p.qty)+'</td><td>'+esc(p.barcode)+'</td></tr>';}
      function run(){
        var D = window.__D__;
        // 用所有捆包的全部板件测最大行高，保证分页在所有捆上都安全
        var allPanels = [];
        D.list.forEach(function(b){ allPanels = allPanels.concat(b.panels); });
        document.getElementById('bMulti').innerHTML = allPanels.map(rowHtml).join('');
        var trs = document.getElementById('bMulti').querySelectorAll('tr');
        var maxRow = 1;
        for (var i=0;i<trs.length;i++){ var h=trs[i].offsetHeight; if(h>maxRow)maxRow=h; }
        var safety = Math.ceil(2*96/25.4);
        document.getElementById('bMulti').innerHTML = '';
        document.getElementById('bSingle').innerHTML = '';
        var Hpx = document.getElementById('probe').clientHeight;
        var fixedMulti = document.getElementById('mMulti').offsetHeight;
        var fixedSingle = document.getElementById('mSingle').offsetHeight;
        var perMulti = Math.max(1, Math.floor((Hpx - fixedMulti - safety) / maxRow));
        var perSingle = Math.max(1, Math.floor((Hpx - fixedSingle - safety) / maxRow));
        var head = '<thead><tr><th style="width:18%">区域</th><th style="width:30%">名称</th><th style="width:26%">尺寸</th><th style="width:8%">数</th><th style="width:18%">条码</th></tr></thead>';
        var pages = [];
        D.list.forEach(function(b){
          var N = b.panels.length;
          var bPages, per;
          if (N <= perSingle) { bPages = 1; per = N; }
          else { per = perMulti; bPages = Math.ceil(N / per); }
          for (var pi=0; pi<bPages; pi++){
            var slice = b.panels.slice(pi*per, pi*per+per);
            var info = '<div class="row"><b>订单号:</b>'+esc(b.orderNo)+'</div>';
            if (bPages===1 && b.customer) info += '<div class="row"><b>客户:</b>'+esc(b.customer)+'</div>';
            info += '<div class="row"><b>包数:</b>第'+b.packNo+'包　板件：'+b.panelCount+'件'+(bPages>1?'　明细 '+(pi+1)+'/'+bPages:'')+'</div>';
            pages.push('<div class="label"><div class="title">'+esc(b.title)+'</div><div class="body">'+info+'<table>'+head+'<tbody>'+slice.map(rowHtml).join('')+'</tbody></table></div></div>');
          }
        });
        // 最后一页去掉 page-break-after，避免多吐一张空白页
        if (pages.length > 0) pages[pages.length - 1] = pages[pages.length - 1].replace('<div class="label">', '<div class="label last">');
        var html = pages.join('');
        document.getElementById('measure').style.display = 'none';
        document.getElementById('out').innerHTML = html;
        setTimeout(function(){ window.print(); }, 150);
      }
      window.onload = function(){ setTimeout(run, 50); };
      <\/script>
      </body></html>`);
      w.document.close();
    }

    // ---------- 板件标签（75mm×45mm，贴小板用，与包装标签不同打印机） ----------
    // 用 qrcodejs 离屏生成二维码（内容=板件编号，扫二维码=输入板件编号，现有扫码逻辑支持 panel_no 匹配）
    function makeQrDataUrl(text) {
      return new Promise(resolve => {
        const box = document.createElement('div');
        box.style.cssText = 'position:fixed;left:-9999px;top:-9999px';
        document.body.appendChild(box);
        try {
          new QRCode(box, { text: String(text == null ? '' : text), width: 256, height: 256, correctLevel: QRCode.CorrectLevel.M });
          setTimeout(() => {
            const canvas = box.querySelector('canvas');
            const url = canvas ? canvas.toDataURL('image/png') : '';
            document.body.removeChild(box);
            resolve(url);
          }, 20);
        } catch (e) {
          document.body.removeChild(box);
          resolve('');
        }
      });
    }

    // 单块板打印入口
    function printPanelLabel(panel) {
      if (!panel) return;
      printPanelLabels([panel]);
    }

    // 批量打印入口（待扫页传全部待扫板件，板件管理页传订单全部板件）
    async function printAllPanelLabels(list) {
      if (!list || list.length === 0) { msgWarning('没有可打印的板件'); return; }
      const total = list.reduce((s, p) => s + Math.max(1, parseInt(p.quantity) || 1), 0);
      if (!await myConfirm(`共 ${list.length} 种板件，按数量共 ${total} 张 75×45mm 标签，确定全部打印吗？`, '批量打印板件标签')) return;
      await printPanelLabels(list);
    }

    // 生成并打印板件标签：每张 75mm×45mm，同编号 quantity>1 时自动出多份
    async function printPanelLabels(panelList) {
      if (!panelList || panelList.length === 0) { msgWarning('没有可打印的板件'); return; }
      const order = currentOrder.value || {};
      const orderNo = String(order.order_no || '').replace(/(油漆|免漆|混油|木皮)$/, '').trim();
      const orderName = String(order.order_name || '');
      const orderDesigner = String(order.designer || '');
      // 按数量展开
      const items = [];
      for (const p of panelList) {
        const qty = Math.max(1, parseInt(p.quantity) || 1);
        for (let k = 0; k < qty; k++) items.push(p);
      }
      const w = window.open('', '_blank');
      if (!w) { msgError('浏览器拦截了打印窗口，请允许本站弹出窗口后重试'); return; }
      w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>正在生成板件标签…</title></head><body style="font-family:Microsoft YaHei;padding:24px;color:#666">正在生成 ' + items.length + ' 张标签，请稍候…</body></html>');
      const rows = [];
      for (const p of items) {
        const bc = String(p.barcode || '');
        rows.push({
          panelNo: String(p.panel_no || ''),
          barcode: bc,
          panelName: String(p.panel_name || ''),
          material: String(p.material || ''),
          color: String(p.color || ''),
          size: `${p.length || 0} ${p.width || 0} ${p.thickness || 0}`,
          area: String(p.area || ''),
          d3: String(p.d3 || ''),
          designer: String(p.d8 || orderDesigner || ''),
          qrText: bc || String(p.panel_no || ''),
        });
      }
      for (const r of rows) { r.qr = await makeQrDataUrl(r.qrText); }
      const orient = panelLabelOrient.value === 'v' ? 'v' : 'h';
      const PW = orient === 'v' ? 45 : 75, PH = orient === 'v' ? 75 : 45;
      const payload = JSON.stringify({ orient, orderNo, orderName, rows })
        .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
      w.document.open();
      w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>板件标签 ${rows.length} 张</title>
      <style>
        @page { size: ${PW}mm ${PH}mm; margin: 0; }
        * { box-sizing: border-box; }
        html,body{margin:0;padding:0;}
        body{font-family:"Microsoft YaHei",Arial;}
        .plabel{width:${PW}mm;overflow:hidden;page-break-after:always;break-after:page;}
        .plabel.last{page-break-after:auto;break-after:auto;}
        /* ===== 横向 75×45 ===== */
        .ph{height:44.8mm;padding:1mm 1.3mm;display:flex;gap:0.6mm;}
        .ph-left{flex:1;min-width:0;display:flex;flex-direction:column;}
        .ph-right{width:15mm;display:flex;flex-direction:column;align-items:center;justify-content:space-between;flex:none;}
        .pl-row{font-size:2.2mm;line-height:1.28;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .pl-row b{font-weight:700;}
        .pl-name{font-size:2.0mm;}
        .pl-material{font-size:2.0mm;}
        .pl-d3{margin-top:0.3mm;font-weight:700;font-size:2.8mm;line-height:1.15;white-space:normal;word-break:break-all;overflow:hidden;}
        .pl-area{margin-top:auto;font-weight:700;font-size:3.2mm;line-height:1.05;border-top:0.3mm solid #000;padding-top:0.4mm;display:flex;align-items:baseline;}
        .pl-area .pl-ar{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;flex:1;min-width:0;}
        .pl-area .pl-bc{font-size:2.4mm;margin-left:1.5mm;font-weight:700;flex:none;}
        .pl-qr-img{width:14mm;height:14mm;display:block;}
        .ph-color{font-size:2.6mm;font-weight:900;line-height:1.1;text-align:center;word-break:break-all;max-height:10mm;overflow:hidden;}
        .ph-designer{font-size:1.7mm;text-align:center;line-height:1.1;word-break:break-all;max-height:4mm;overflow:hidden;}
        /* ===== 纵向 45×75 ===== */
        .pv{height:74.8mm;padding:1.2mm;display:flex;flex-direction:column;}
        .pv-color{font-size:3.2mm;font-weight:900;text-align:center;border-bottom:0.2mm solid #000;padding-bottom:0.6mm;margin-bottom:0.5mm;word-break:break-all;}
        .pv .pl-row{font-size:2.5mm;line-height:1.3;}
        .pv .pl-name{font-size:2.3mm;}
        .pv .pl-d3{font-size:3.0mm;margin-top:0.5mm;white-space:normal;word-break:break-all;}
        .pv-qr{flex:none;display:flex;justify-content:center;margin:2mm 0 1mm;}
        .pv-qr img{width:24mm;height:24mm;display:block;}
        .pv .pl-area{font-size:3.4mm;}
        .pv .pl-area .pl-bc{font-size:2.6mm;}
        .pv-designer{font-size:1.9mm;text-align:center;margin-top:0.5mm;border-top:0.2mm solid #000;padding-top:0.4mm;word-break:break-all;}
      </style></head><body>
      <div id="out"></div>
      <script>
      window.__D__ = ${payload};
      function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
      function topRowsHtml(d){
        // 前6行：订单号/订单名/材质/部件/完工/板号（材质去掉颜色，颜色独立放大）
        return '<div class="pl-row"><b>订单号 </b>'+esc(D.orderNo)+'</div>'
          + '<div class="pl-row pl-name"><b>订单名 </b>'+esc(D.orderName)+'</div>'
          + '<div class="pl-row pl-material"><b>材质 </b>'+esc(d.material)+'</div>'
          + '<div class="pl-row"><b>部件 </b>'+esc(d.panelName)+'</div>'
          + '<div class="pl-row"><b>完工 </b>'+esc(d.size)+'</div>'
          + '<div class="pl-row"><b>板号 </b>'+esc(d.panelNo)+'</div>';
      }
      function d3Html(d){
        return d.d3 ? '<div class="pl-d3">'+esc(d.d3)+'</div>' : '';
      }
      function areaHtml(d){
        return '<div class="pl-area"><span class="pl-ar">'+esc(d.area)+'</span><span class="pl-bc">'+esc(d.barcode || d.panelNo)+'</span></div>';
      }
      function one(d, isLast){
        var cls='plabel '+(D.orient==='v'?'pv':'ph')+(isLast?' last':'');
        var h = '<div class="'+cls+'">';
        if (D.orient === 'v') {
          // 纵向：颜色顶 → 主文本 → D3 → QR → area → designer
          h += '<div class="pv-color">'+esc(d.color)+'</div>'
            + '<div class="pl-main">'+topRowsHtml(d)+d3Html(d)+'</div>'
            + '<div class="pv-qr"><img src="'+d.qr+'"></div>'
            + areaHtml(d)
            + (d.designer ? '<div class="pv-designer">设计师：'+esc(d.designer)+'</div>' : '');
        } else {
          // 横向：左=文本+D3+area；右=颜色顶 + QR中 + 设计师底
          h += '<div class="ph-left">'+topRowsHtml(d)+d3Html(d)+areaHtml(d)+'</div>'
            + '<div class="ph-right">'
            + (d.color ? '<div class="ph-color">'+esc(d.color)+'</div>' : '<div></div>')
            + '<img class="pl-qr-img" src="'+d.qr+'">'
            + (d.designer ? '<div class="ph-designer">'+esc(d.designer)+'</div>' : '<div></div>')
            + '</div>';
        }
        return h + '</div>';
      }
      var D = window.__D__;
      document.getElementById('out').innerHTML = D.rows.map(function(d,i){return one(d, i===D.rows.length-1);}).join('');
      function doPrint(){ setTimeout(function(){ window.print(); }, 120); }
      var imgs = Array.prototype.slice.call(document.querySelectorAll('img'));
      var left = imgs.length;
      if (!left) { doPrint(); } else { imgs.forEach(function(im){ im.onload = im.onerror = function(){ if(--left===0) doPrint(); }; }); }
      <\/script>
      </body></html>`);
      w.document.close();
    }

    function doExportPackingList() {
      if (bundles.value.length === 0) {
        msgWarning('该订单暂无捆包');
        return;
      }
      // 捆包明细存在 bundleItemsMap 中，需拼装到每个捆包上再导出
      const bundlesWithItems = bundles.value.map(b => Object.assign({}, b, { items: bundleItemsMap[b.id] || [] }));
      exportPackingList(currentOrder.value, bundlesWithItems, panelMap);
    }

    function doExportPanels() {
      const list = panels.value;
      if (!list || list.length === 0) { msgWarning('没有可导出的板件'); return; }
      const order = currentOrder.value || {};
      // 收集有值的 D1~D8 字段
      const usedDFields = new Set();
      list.forEach(p => { for (let i = 1; i <= 8; i++) { const f = 'd' + i; if (p[f]) usedDFields.add(f); } });
      const dSorted = [...usedDFields].sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)));
      const rows = list.map(p => {
        const row = {
          '订单号': order.order_no || '',
          '订单名称': order.order_name || '',
          '客户': order.customer || '',
          '设计师': order.designer || '',
          '板件编号': p.panel_no || '',
          '板件名称': p.panel_name || '',
          '区域': p.area || '',
          '长(mm)': p.length,
          '宽(mm)': p.width,
          '厚(mm)': p.thickness,
          '数量': p.quantity,
          '材质': p.material || '',
          '颜色': p.color || '',
          '条形码': p.barcode || '',
          '加工备注': p.process_note || '',
          '状态': p.status || '',
        };
        dSorted.forEach(f => { row[f.toUpperCase()] = p[f] || ''; });
        return row;
      });
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, '板件清单');
      XLSX.writeFile(wb, `${order.order_no || '订单'}_板件清单.xlsx`);
      msgSuccess(`已导出 ${rows.length} 块板件到下载文件夹`);
    }

    // ---------- 扫码打包 ----------
    const scanOrderId = ref(null);
    const scanCode = ref('');
    const scanInput = ref(null);
    const scanEntries = ref([]); // [{panel_id, count}]
    const scanPacker = ref('');
    const scanFlash = ref(''); // 'ok' / 'err' / 'warn' / ''
    let _flashTimer = null;
    let _audioCtx = null;

    // ===== 待扫板件 高级筛选引擎 =====
    // 字段元数据：决定操作符和值类型
    const SCAN_FILTER_FIELDS = [
      { key: 'area', label: '区域', type: 'text' },
      { key: 'panel_no', label: '编号', type: 'text' },
      { key: 'panel_name', label: '名称', type: 'text' },
      { key: 'length', label: '高(mm)', type: 'num' },
      { key: 'width', label: '宽(mm)', type: 'num' },
      { key: 'thickness', label: '厚(mm)', type: 'num' },
      { key: 'quantity', label: '数量', type: 'num' },
      { key: 'barcode', label: '条码', type: 'text' },
      { key: 'material', label: '材质', type: 'text' },
      { key: 'color', label: '颜色', type: 'text' },
      { key: 'd1', label: 'D1', type: 'text' },
      { key: 'd2', label: 'D2', type: 'text' },
      { key: 'd3', label: 'D3', type: 'text' },
      { key: 'd4', label: 'D4', type: 'text' },
    ];
    const SCAN_OPS = {
      text: [
        { key: 'contains', label: '包含' },
        { key: 'not_contains', label: '不包含' },
        { key: 'eq', label: '等于' },
        { key: 'ne', label: '不等于' },
        { key: 'is_empty', label: '为空' },
        { key: 'not_empty', label: '不为空' },
      ],
      num: [
        { key: 'eq', label: '=' },
        { key: 'ne', label: '≠' },
        { key: 'gt', label: '>' },
        { key: 'gte', label: '≥' },
        { key: 'lt', label: '<' },
        { key: 'lte', label: '≤' },
        { key: 'between', label: '介于' },
        { key: 'is_empty', label: '为空' },
        { key: 'not_empty', label: '不为空' },
      ],
    };
    const scanFieldMeta = (key) => SCAN_FILTER_FIELDS.find(f => f.key === key) || SCAN_FILTER_FIELDS[0];
    const scanOpsFor = (fieldKey) => SCAN_OPS[scanFieldMeta(fieldKey).type];
    const scanConditions = ref([{ field: 'length', op: 'gte', val: '', val2: '' }]); // 默认空条件，不生效
    const scanLogic = ref('AND');
    function addScanCond() { scanConditions.value.push({ field: 'length', op: 'gte', val: '', val2: '' }); }
    function removeScanCond(i) { scanConditions.value.splice(i, 1); if (scanConditions.value.length === 0) addScanCond(); }
    function resetScanConds() { scanConditions.value = [{ field: 'length', op: 'gte', val: '', val2: '' }]; scanLogic.value = 'AND'; }
    function _emptyCond(c) {
      if (!c.field) return true;
      if (c.op === 'is_empty' || c.op === 'not_empty') return false;
      if (c.op === 'between') return !(c.val !== '' && c.val2 !== '');
      return c.val === '' || c.val == null;
    }
    function _toNum(v) { const n = parseFloat(v); return isNaN(n) ? null : n; }
    function evalScanCond(cond, panel) {
      const v = panel[cond.field];
      const isText = scanFieldMeta(cond.field).type === 'text';
      const sv = String(v == null ? '' : v);
      if (cond.op === 'is_empty') return sv.trim() === '';
      if (cond.op === 'not_empty') return sv.trim() !== '';
      if (isText) {
        const kw = String(cond.val == null ? '' : cond.val).toLowerCase();
        switch (cond.op) {
          case 'contains': return sv.toLowerCase().includes(kw);
          case 'not_contains': return !sv.toLowerCase().includes(kw);
          case 'eq': return sv === String(cond.val);
          case 'ne': return sv !== String(cond.val);
          default: return true;
        }
      } else {
        const nv = _toNum(v);
        const na = _toNum(cond.val);
        if (nv == null || na == null) return false;
        switch (cond.op) {
          case 'eq': return nv === na;
          case 'ne': return nv !== na;
          case 'gt': return nv > na;
          case 'gte': return nv >= na;
          case 'lt': return nv < na;
          case 'lte': return nv <= na;
          case 'between': {
            const nb = _toNum(cond.val2); if (nb == null) return false;
            const [lo, hi] = na <= nb ? [na, nb] : [nb, na];
            return nv >= lo && nv <= hi;
          }
          default: return true;
        }
      }
    }

    const scanOrder = computed(() => orders.value.find(o => o.id === scanOrderId.value) || null);
    const scanPendingPanels = computed(() => {
      let list = panels.value.filter(p => p.status === '待打包');
      const activeConds = scanConditions.value.filter(c => !_emptyCond(c));
      if (activeConds.length > 0) {
        list = list.filter(p => {
          const results = activeConds.map(c => evalScanCond(c, p));
          return scanLogic.value === 'OR' ? results.some(Boolean) : results.every(Boolean);
        });
      }
      return list;
    });
    const scanTotalCount = computed(() => scanEntries.value.reduce((s, e) => s + e.count, 0));
    // 大订单（数百块板件）时整表渲染非常慢：待扫列表最多渲染100条，更多用筛选查找；
    // 已打捆卡片只渲染最近30捆（倒序，最新在前），历史捆包去"标签报表"页查看打印。
    const scanPendingShown = computed(() => scanPendingPanels.value.slice(0, 100));
    const scanRecentBundles = computed(() => bundles.value.slice(-30).reverse());
    const scanEntryPanels = computed(() => scanEntries.value.map(e => ({ ...(panelMap[e.panel_id] || {}), scan_count: e.count })));
    function scanEntryCount(panelId) {
      const e = scanEntries.value.find(x => x.panel_id === panelId);
      return e ? e.count : 0;
    }

    // 声音提示（成功/警告/失败），无音频设备时静默
    function playBeep(kind) {
      try {
        _audioCtx = _audioCtx || new (window.AudioContext || window.webkitAudioContext)();
        const ctx = _audioCtx;
        const now = ctx.currentTime;
        const notes = kind === 'ok' ? [880, 1320] : kind === 'warn' ? [660, 660] : [220, 160];
        notes.forEach((f, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = f;
          osc.connect(gain); gain.connect(ctx.destination);
          const t0 = now + i * 0.12;
          gain.gain.setValueAtTime(0.0001, t0);
          gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.1);
          osc.start(t0); osc.stop(t0 + 0.12);
        });
      } catch (e) { /* 忽略 */ }
    }

    function flashScan(kind) {
      scanFlash.value = kind;
      clearTimeout(_flashTimer);
      _flashTimer = setTimeout(() => { scanFlash.value = ''; }, 450);
    }

    // ---------- 语音播报（浏览器自带语音合成，离线可用，无需联网） ----------
    const voiceEnabled = ref(false);
    const voiceTemplate = ref('扫码成功');

    // 模板渲染：{字段名} 替换为板件数据，空字段清成空串并清理多余分隔符
    function voiceRender(tpl, panel) {
      let out = String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => {
        const v = panel ? panel[k] : '';
        const s = (v === null || v === undefined) ? '' : String(v).trim();
        return s;
      });
      out = out.replace(/\s+/g, ' ').trim();
      // 空字段会留下连续/悬空的分隔符（如 ",," 或开头逗号），合并并清理，避免语音怪异停顿
      out = out.replace(/([，,、；;：:]\s*)+/g, '$1');
      out = out.replace(/^[，,、；;：:\s]+/, '');
      out = out.replace(/[，,、；;：:]+$/g, '').trim(); // 去尾部悬空标点
      return out;
    }

    function speakText(text) {
      try {
        if (!('speechSynthesis' in window) || !text) return;
        window.speechSynthesis.cancel(); // 连续扫码时打断上一条，避免排队延迟
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'zh-CN';
        u.rate = 1.1;
        window.speechSynthesis.speak(u);
      } catch (e) { /* 无语音设备时静默 */ }
    }

    // 扫码成功：按自定义模板播报板件信息（如加工备注，提醒工人检查）
    function voiceAnnouncePanel(panel) {
      if (!voiceEnabled.value) return;
      const text = voiceRender(voiceTemplate.value, panel);
      if (text) speakText(text);
    }

    // 扫码出错：固定短语提示（车间工人不一定盯着屏幕）
    function voiceAnnounceError(text) {
      if (voiceEnabled.value) speakText(text);
    }

    function focusScanInput() {
      setTimeout(() => { if (scanInput.value) scanInput.value.focus(); }, 30);
    }

    // 一次性取回捆包明细并按捆包分组（替代逐捆查询，捆包多时明显提速）
    async function groupItemsByBundle(bundleList) {
      const allItems = await DB.getAll('bundle_items');
      const byBundle = {};
      for (const it of allItems) {
        (byBundle[it.bundle_id] = byBundle[it.bundle_id] || []).push(it);
      }
      Object.keys(bundleItemsMap).forEach(k => delete bundleItemsMap[k]);
      for (const b of bundleList) bundleItemsMap[b.id] = byBundle[b.id] || [];
    }

    // 扫码枪自动识别：扫码枪输入速度极快且通常不带回车后缀，
    // 输入停顿 300ms 即视为扫码完成，自动提交（带回车后缀的扫码枪仍走回车逻辑，不会重复触发）
    let _scanAutoTimer = null;
    watch(scanCode, (v) => {
      if (_scanAutoTimer) { clearTimeout(_scanAutoTimer); _scanAutoTimer = null; }
      const code = (v || '').trim();
      if (!code || view.value !== 'scan') return;
      _scanAutoTimer = setTimeout(() => {
        _scanAutoTimer = null;
        if (view.value !== 'scan') return;
        if (!(scanCode.value || '').trim()) return; // 已被回车/识别处理清空
        onScanEnter();
      }, 300);
    });

    // 从二维码原文中提取所有可能的编号候选（兼容纯编号、JSON、组合串）
    function extractCodeCandidates(raw) {
      const out = [];
      const add = (v) => {
        const s = String(v == null ? '' : v).trim();
        if (s) out.push(s);
      };
      add(raw);
      try {
        const obj = JSON.parse(raw);
        const walk = (v) => {
          if (v === null || v === undefined) return;
          if (typeof v === 'string' || typeof v === 'number') add(v);
          else if (Array.isArray(v)) v.forEach(walk);
          else if (typeof v === 'object') Object.keys(v).forEach(k => { add(k); walk(v[k]); });
        };
        walk(obj);
      } catch (e) { /* 不是 JSON */ }
      String(raw).split(/[\s,;|，；、/\\]+/).forEach(s => { if (s.trim().length >= 2) add(s.trim()); });
      return [...new Set(out.map(s => String(s).trim()).filter(Boolean))];
    }

    // 在板件列表中按条码/编号匹配：先精确，再包含（取唯一最高分）
    function matchPanelByCode(code, list) {
      const cands = extractCodeCandidates(code);
      const norm = s => String(s == null ? '' : s).trim().toUpperCase();
      for (const getter of [p => p.barcode, p => p.panel_no]) {
        for (const c of cands) {
          const hit = list.find(p => { const v = getter(p); return v && norm(v) === norm(c); });
          if (hit) return { panel: hit };
        }
      }
      const matches = [];
      list.forEach(p => {
        [p.barcode, p.panel_no].forEach(v0 => {
          const v = norm(v0);
          if (v.length < 3) return;
          for (const c of cands) {
            const cu = norm(c);
            if (cu.length < 3) continue;
            if (cu === v || cu.includes(v) || v.includes(cu)) matches.push({ id: p.id, score: v.length });
          }
        });
      });
      if (matches.length === 0) return null;
      const top = Math.max(...matches.map(m => m.score));
      const topIds = [...new Set(matches.filter(m => m.score === top).map(m => m.id))];
      if (topIds.length === 1) return { panel: list.find(p => p.id === topIds[0]) };
      return { ambiguous: true };
    }

    function matchOrderByCode(code) {
      const cands = extractCodeCandidates(code);
      const norm = s => String(s == null ? '' : s).trim().toUpperCase();
      for (const c of cands) {
        const hit = orders.value.find(o => o.order_no && norm(o.order_no) === norm(c));
        if (hit) return hit;
      }
      const matches = [];
      orders.value.forEach(o => {
        const v = norm(o.order_no);
        if (v.length < 2) return;
        for (const c of cands) {
          const cu = norm(c);
          if (cu.length >= 2 && (cu === v || cu.includes(v))) matches.push({ id: o.id, score: v.length });
        }
      });
      if (matches.length) {
        const top = Math.max(...matches.map(m => m.score));
        const ids = [...new Set(matches.filter(m => m.score === top).map(m => m.id))];
        if (ids.length === 1) return orders.value.find(o => o.id === ids[0]);
      }
      return null;
    }

    async function loadScanData() {
      if (!scanOrderId.value) {
        Object.keys(bundleItemsMap).forEach(k => delete bundleItemsMap[k]);
        Object.keys(panelMap).forEach(k => delete panelMap[k]);
        panels.value = [];
        bundles.value = [];
        return;
      }
      currentOrder.value = await DB.get('orders', scanOrderId.value);
      const freshPanels = await DB.getByIndex('panels', 'order_id', scanOrderId.value);
      const freshBundles = await DB.getByIndex('bundles', 'order_id', scanOrderId.value);
      mergeIntoReactive(panels, freshPanels);
      mergeIntoReactive(bundles, freshBundles);
      syncPanelMap(panels.value);
      await groupItemsByBundle(bundles.value);
    }

    async function onScanOrderChange() {
      scanEntries.value = [];
      scanCode.value = '';
      await loadScanData();
      focusScanInput();
    }

    async function enterScanView() {
      await loadOrders();
      if (scanOrderId.value) await loadScanData();
      focusScanInput();
    }

    async function onScanEnter() {
      const code = (scanCode.value || '').trim();
      if (!code) return;
      scanCode.value = '';
      focusScanInput();
      if (!scanOrderId.value) {
        const o = matchOrderByCode(code);
        if (o) {
          scanOrderId.value = o.id;
          onScanOrderChange();
          msgSuccess(`已选择订单：${o.order_no}${o.order_name ? ' - ' + o.order_name : ''}`);
          playBeep('ok');
          return;
        }
        msgError('请先在上方选择订单（或扫描订单二维码）');
        playBeep('err'); flashScan('err');
        return;
      }
      const m = matchPanelByCode(code, panels.value);
      if (!m) {
        msgError(`未找到板件：${code}`);
        playBeep('err'); flashScan('err'); voiceAnnounceError('未找到板件');
        return;
      }
      if (m.ambiguous) {
        msgError('该码匹配到多个板件，请核对条形码/编号');
        playBeep('err'); flashScan('err'); voiceAnnounceError('匹配到多个板件，请核对');
        return;
      }
      const p = m.panel;
      if (p.status === '已打包') {
        let bundleNo = '';
        for (const b of bundles.value) {
          if ((bundleItemsMap[b.id] || []).some(it => it.panel_id === p.id)) { bundleNo = b.bundle_no; break; }
        }
        msgError(`板件 ${p.panel_no || p.panel_name || ''} 已打包${bundleNo ? '（' + bundleNo + '）' : ''}，请勿重复扫描`);
        playBeep('warn'); flashScan('warn'); voiceAnnounceError('该板件已打包，请勿重复扫描');
        return;
      }
      const qty = p.quantity || 1;
      const entry = scanEntries.value.find(e => e.panel_id === p.id);
      if (!entry) {
        scanEntries.value.push({ panel_id: p.id, count: 1 });
      } else if (entry.count < qty) {
        entry.count++;
      } else {
        msgWarning(`板件 ${p.panel_no || p.panel_name || ''} 已扫够 ${qty} 件`);
        playBeep('warn'); flashScan('warn'); voiceAnnounceError('该板件已扫够数量');
        return;
      }
      msgSuccess(`✓ ${p.area ? '[' + p.area + '] ' : ''}${p.panel_name || ''} ${p.length || 0}×${p.width || 0}（${entry ? entry.count : 1}/${qty}）`);
      playBeep('ok'); flashScan('ok');
      voiceAnnouncePanel(p); // 语音播报：播自定义模板内容（如加工备注）
      await markScanStarted(scanOrderId.value); // 扫到第一件就开始：状态自动变为"正在打包"
      await maybeAutoFinish();
    }

    // 鼠标点"扫码"按钮：和扫码枪走同一套校验/语音/本捆累计/自动成捆逻辑，
    // 但直接按面板对象匹配（不依赖条码唯一性），条码为空或重复也能用。
    async function clickScanPanel(row) {
      if (!scanOrderId.value) { msgWarning('请先选择订单'); return; }
      if (currentOrder.value && currentOrder.value.locked === 1) { msgWarning('该订单板件已打包完成并锁定'); return; }
      const p = panelMap[row.id] || row;
      if (p.status === '已打包') { msgWarning(`板件 ${p.panel_no || p.panel_name || ''} 已打包，请勿重复扫描`); playBeep('warn'); flashScan('warn'); return; }
      const qty = p.quantity || 1;
      const entry = scanEntries.value.find(e => e.panel_id === p.id);
      if (!entry) scanEntries.value.push({ panel_id: p.id, count: 1 });
      else if (entry.count < qty) entry.count++;
      else { msgWarning(`板件 ${p.panel_no || p.panel_name || ''} 已扫够 ${qty} 件`); playBeep('warn'); flashScan('warn'); return; }
      msgSuccess(`✓ ${p.area ? '[' + p.area + '] ' : ''}${p.panel_name || ''} ${p.length || 0}×${p.width || 0}（${entry ? entry.count : 1}/${qty}）`);
      playBeep('ok'); flashScan('ok');
      voiceAnnouncePanel(p);
      await markScanStarted(scanOrderId.value);
      await maybeAutoFinish();
    }

    // 一键扫码：把当前筛选结果里的板件全部整块加入本捆
    // 注意：必须遍历 scanPendingPanels（完整筛选结果），不能用 scanPendingShown
    //（后者为渲染性能截断到前 100 条）——否则待扫超过 100 块时永远扫不到第 101 块起
    async function bulkScanFiltered() {
      if (!scanOrderId.value) { msgWarning('请先选择订单'); return; }
      if (currentOrder.value && currentOrder.value.locked === 1) { msgWarning('该订单板件已打包完成并锁定，如需修改请先解锁'); return; }
      if (scanPendingPanels.value.length === 0) { msgWarning('待扫列表为空，请先筛选'); return; }

      const affected = [];
      let skipped = 0;
      for (const row of scanPendingPanels.value) {
        const p = panelMap[row.id] || row;
        if (p.status === '已打包') { skipped++; continue; }
        const qty = p.quantity || 1;
        const entry = scanEntries.value.find(e => e.panel_id === p.id);
        if (entry && entry.count >= qty) { skipped++; continue; }
        if (entry) entry.count = qty;
        else scanEntries.value.push({ panel_id: p.id, count: qty });
        affected.push(p);
      }
      if (affected.length === 0) { msgWarning('筛选结果里没有未扫满的板件'); return; }
      await markScanStarted(scanOrderId.value);
      msgSuccess(`✓ 已扫入 ${affected.length} 块板件（共 ${affected.reduce((s, p) => s + (p.quantity || 1), 0)} 件）`);
      playBeep('ok'); flashScan('ok');
      // 语音播报第一条，避免 80 条逐条播太吵
      if (affected[0]) voiceAnnouncePanel(affected[0]);
      await maybeAutoFinish();
    }

    async function removeScanEntry(panelId) {
      scanEntries.value = scanEntries.value.filter(e => e.panel_id !== panelId);
      if (scanEntries.value.length === 0) await resetScanStatusIfIdle();
      focusScanInput();
    }

    async function clearScanEntries() {
      scanEntries.value = [];
      await resetScanStatusIfIdle();
      focusScanInput();
    }

    async function finishScanBundle() {
      if (scanEntries.value.length === 0) { msgWarning('本捆还没有扫描板件'); return; }
      if (currentOrder.value && currentOrder.value.locked === 1) {
        msgWarning('该订单板件已打包完成并锁定，不能继续打捆。如需修改请先解锁。');
        return;
      }
      let length = 0, width = 0, height = 0, total = 0;
      for (const e of scanEntries.value) {
        const p = panelMap[e.panel_id];
        if (!p) continue;
        length = Math.max(length, p.length || 0);
        width = Math.max(width, p.width || 0);
        height += (p.thickness || 0) * e.count;
        total += e.count;
      }
      const [cbL, cbW] = calcCardboardSize(length, width, height);
      let max = 0;
      for (const b of bundles.value) {
        const mm = /^B(\d+)$/.exec(b.bundle_no || '');
        if (mm) max = Math.max(max, parseInt(mm[1], 10));
      }
      const bundleNo = `B${String(max + 1).padStart(3, '0')}`;
      const bundleId = await DB.add('bundles', {
        order_id: scanOrderId.value, bundle_no: bundleNo,
        length: Math.round(length * 10) / 10, width: Math.round(width * 10) / 10,
        height: Math.round(height * 10) / 10, panel_count: total,
        cardboard_length: cbL, cardboard_width: cbW,
        packed_at: new Date().toISOString(), packer: scanPacker.value || '扫码打包',
      });
      for (const e of scanEntries.value) {
        const p = panelMap[e.panel_id];
        if (!p) continue;
        const qty = p.quantity || 1;
        const partial = e.count < qty;
        await DB.add('bundle_items', {
          bundle_id: bundleId, panel_id: p.id, quantity: e.count, partial: partial || false,
        });
        if (partial) {
          p.quantity = qty - e.count; // 剩余数量保留待打包
        } else {
          p.status = '已打包';
        }
        await DB.put('panels', p);
      }
      await updateOrderStatus(scanOrderId.value);
      scanEntries.value = [];
      await addLog('扫码打捆', `${bundleNo}（${total}块，${scanPacker.value || '扫码打包'}）`);
      // 先给扫码员成功反馈，列表刷新放到后台执行，避免大数据量时界面卡顿感
      msgSuccess(`${bundleNo} 成捆！共 ${total} 块，纸皮 ${cbL}×${cbW}mm，可打印标签`);
      playBeep('ok');
      focusScanInput();
      loadScanData();
      loadOrders();
      scheduleAutoBackup(); // 完成打捆后自动备份（最关键的记录变化）
    }

    // 扫码后的统一收尾判断：
    // 1) 本捆达到建议层数 → 成捆（原 scanAutoFinish 行为）
    // 2) 该订单所有待打包板件都已扫满（含本捆累计）→ 自动成捆收尾，
    //    成捆后板件全部变"已打包"，订单状态自动变为"板件打包完成"
    async function maybeAutoFinish() {
      if (scanEntries.value.length === 0) return;
      // 全部待打包板件都已扫满（含本捆累计）→ 自动成捆收尾
      const pending = panels.value.filter(p => p.status === '待打包');
      if (pending.length === 0) return;
      const allCovered = pending.every(p => {
        const e = scanEntries.value.find(x => x.panel_id === p.id);
        return e && e.count >= (p.quantity || 1);
      });
      if (!allCovered) return;
      msgSuccess('全部板件已扫完，自动完成本捆');
      await finishScanBundle();
    }

    // ---------- Excel 导入 ----------
    const templates = ref([]);
    const importStep = ref(0);
    const importFile = ref(null);
    const importFileInput = ref(null);
    const backupInput = ref(null);
    const importItems = ref([]);
    const importErrors = ref([]);
    const importWarnings = ref([]);
    const importResultCount = ref(0);
    const importedOrderId = ref(null);
    const importForm = reactive({ templateId: null, order_no: '', order_name: '', customer: '', designer: '', area: '' });
    const isDraggingImport = ref(false);

    function onImportDrop(e) {
      isDraggingImport.value = false;
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      const name = String(f.name || '').toLowerCase();
      if (!name.endsWith('.xlsx') && !name.endsWith('.xls') && !name.endsWith('.csv')) {
        msgWarning('请拖入 Excel 文件（.xlsx / .xls / .csv）');
        return;
      }
      importFile.value = f;
      autoFillOrderFromFile(f);
    }

    async function loadTemplates() {
      let list = await DB.getAll('templates');
      if (list.length === 0) {
        await DB.add('templates', { name: '默认模板', is_default: 1, config: DEFAULT_TEMPLATE_CONFIG() });
        list = await DB.getAll('templates');
      }
      templates.value = list;
      if (!importForm.templateId) {
        const def = list.find(t => t.is_default === 1) || list[0];
        if (def) importForm.templateId = def.id;
      }
    }

    function handleImportFileChange(e) {
      const f = e.target.files[0] || null;
      importFile.value = f;
      if (!f) return;
      // 选完文件立即解析，用 D5~D8 自动填充订单号/名称/客户/设计师（填充后仍可手动改）
      autoFillOrderFromFile(f);
    }

    // 从已解析的数据行里取各字段第一个非空值（跳过标题——parseExcelFile 已按表头转对象）
    function autoFillOrderMeta(items) {
      const pick = (field) => {
        for (const it of items || []) {
          const v = String((it && it[field]) || '').trim();
          if (v) return v;
        }
        return '';
      };
      const v6 = pick('d6'); if (v6) importForm.order_no = v6;      // D6 工厂单号→订单号
      const v5 = pick('d5'); if (v5) importForm.order_name = v5;    // D5 项目地址→订单名称
      const v7 = pick('d7'); if (v7) importForm.customer = v7;      // D7 客户名称→客户
      const v8 = pick('d8'); if (v8) importForm.designer = v8;      // D8 设计师→设计师
      return !!(v6 || v5 || v7 || v8);
    }

    async function autoFillOrderFromFile(file) {
      try {
        const tpl = templates.value.find(t => t.id === importForm.templateId);
        const items = await parseExcelFile(file, tpl ? tpl.config : DEFAULT_TEMPLATE_CONFIG());
        const filled = autoFillOrderMeta(items);
        if (filled) msgSuccess('已从文件自动识别订单信息，可手动修改');
      } catch (err) {
        // 解析失败不提示，点"预览"时会再报
      }
    }

    async function doPreviewImport() {
      if (!importFile.value) { msgWarning('请选择Excel文件'); return; }
      try {
        const tpl = templates.value.find(t => t.id === importForm.templateId);
        const config = tpl ? tpl.config : DEFAULT_TEMPLATE_CONFIG();
        importItems.value = await parseExcelFile(importFile.value, config);
        autoFillOrderMeta(importItems.value);
        const result = validateItems(importItems.value, config);
        importErrors.value = result.errors;
        importWarnings.value = result.warnings;
        importStep.value = 1;
      } catch (err) {
        msgError('解析失败: ' + err.message);
      }
    }

    // 从文件名或板件内容自动判断订单类型（油漆/免漆）
    function detectOrderType(fileName, items) {
      const fn = String(fileName || '').toLowerCase();
      if (fn.includes('_油漆') || fn.includes('油漆.')) return '油漆';
      if (fn.includes('_免漆') || fn.includes('免漆.')) return '免漆';
      if (fn.includes('_混油') || fn.includes('混油.')) return '油漆';
      if (fn.includes('_木皮') || fn.includes('木皮.')) return '油漆';
      // 文件名没说，看板件内容里的材料字段
      const mats = (items || []).map(i => String(i.material || '')).join(' ');
      const hasPaint = /木皮|混油/.test(mats);
      const hasLam = /免漆/.test(mats);
      if (hasPaint && !hasLam) return '油漆';
      if (hasLam && !hasPaint) return '免漆';
      return '';
    }

    // 重复条码弹窗
    function exportDupBarcodes(dups) {
      if (!dups || dups.length === 0) return;
      const ws = XLSX.utils.json_to_sheet(dups.map(d => ({
        '条形码': d.barcode, '来源': d.source,
        '订单号': d.order_no || '', '板件编号': d.panel_no || '',
        '板件名称': d.panel_name || '',
      })));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, '重复条码');
      XLSX.writeFile(wb, '重复条码清单.xlsx');
    }
    // 挂 window 供弹窗 HTML 按钮调用
    window._exportDupBarcodes = exportDupBarcodes;
    let _dupBarcodeDups = null;
    async function checkDupBarcodesAndConfirm() {
      const list = importItems.value;
      if (!list || list.length === 0) { await doConfirmImport(); return; }
      const dups = [];
      const bcCount = {};
      list.forEach((it) => {
        const bc = String(it.barcode || '').trim();
        if (!bc) return;
        if (!bcCount[bc]) bcCount[bc] = [];
        bcCount[bc].push(it);
      });
      Object.entries(bcCount).forEach(([bc, items]) => {
        if (items.length > 1) {
          items.forEach(it => dups.push({ barcode: bc, source: '本次导入文件内重复', order_no: importForm.order_no, panel_no: it.panel_no, panel_name: it.panel_name }));
        }
      });
      const allPanels = await DB.getAll('panels');
      for (const it of list) {
        const bc = String(it.barcode || '').trim();
        if (!bc) continue;
        const existing = allPanels.find(p => String(p.barcode || '').trim() === bc);
        if (existing && !dups.some(d => d.barcode === bc && d.source.startsWith('已存在'))) {
          const existingOrder = orders.value.find(o => o.id === existing.order_id);
          dups.push({
            barcode: bc,
            source: existingOrder ? `已存在于订单 ${existingOrder.order_no}` : '已存在于其他板件',
            order_no: existingOrder ? existingOrder.order_no : '',
            panel_no: existing.panel_no, panel_name: existing.panel_name,
          });
        }
      }
      if (dups.length === 0) { await doConfirmImport(); return; }
      const seen = new Set();
      const uniqueDups = dups.filter(d => { const k = d.barcode + '|' + d.source; if (seen.has(k)) return false; seen.add(k); return true; });
      const bcList = [...new Set(uniqueDups.map(d => d.barcode))];
      _dupBarcodeDups = uniqueDups;
      const tableRows = uniqueDups.map(d =>
        `<tr style="font-size:13px"><td style="padding:4px 8px;border-bottom:1px solid #ebeef5">${d.barcode}</td><td style="padding:4px 8px;border-bottom:1px solid #ebeef5;color:${d.source.startsWith('本次')?'#e6a23c':'#f56c6c'}">${d.source}</td><td style="padding:4px 8px;border-bottom:1px solid #ebeef5">${d.panel_no||''}</td><td style="padding:4px 8px;border-bottom:1px solid #ebeef5">${d.panel_name||''}</td></tr>`
      ).join('');
      const html = `<div style="margin-bottom:12px;color:#606266">本次导入共发现 <b style="color:#f56c6c">${bcList.length}</b> 个重复条码（${uniqueDups.length} 处重复记录），详情如下：</div>
        <div style="max-height:280px;overflow:auto;border:1px solid #ebeef5;border-radius:4px;margin-bottom:10px">
          <table style="width:100%;border-collapse:collapse">
            <thead><tr style="background:#f5f7fa;font-weight:700;font-size:13px">
              <th style="padding:6px 8px;text-align:left;width:130px">条形码</th>
              <th style="padding:6px 8px;text-align:left;width:170px">来源</th>
              <th style="padding:6px 8px;text-align:left;width:100px">板件编号</th>
              <th style="padding:6px 8px;text-align:left">板件名称</th>
            </tr></thead><tbody>${tableRows}</tbody>
          </table>
        </div>
        <button onclick="window._exportDupBarcodes(window.__dupBarcodeDups)" style="padding:6px 14px;border:1px solid #409eff;background:#fff;color:#409eff;border-radius:4px;cursor:pointer;font-size:13px">📊 导出重复清单（Excel）</button>`;
      window.__dupBarcodeDups = uniqueDups;
      try {
        await ElementPlus.ElMessageBox.alert(html, '⚠️ 检测到重复条码', {
          dangerouslyUseHTMLString: true,
          confirmButtonText: '✅ 继续导入（可能覆盖）',
          showCancelButton: true,
          cancelButtonText: '❌ 取消',
          customClass: 'dup-bc-dialog',
        });
        await doConfirmImport();
      } catch (_) { /* 用户点取消 */ }
    }

    async function doConfirmImport() {
      try {
        const fileName = importFile.value ? importFile.value.name : '';
        const type = detectOrderType(fileName, importItems.value);
        const orderId = await DB.add('orders', {
          order_no: importForm.order_no, order_name: importForm.order_name,
          customer: importForm.customer, designer: importForm.designer,
          area: importForm.area, status: '待打包', type: type,
          created_at: new Date().toISOString(),
        });
        for (const item of importItems.value) {
          const panelData = {
            order_id: orderId, panel_no: item.panel_no || '', panel_name: item.panel_name || '',
            area: item.area || '',
            length: Number(item.length) || 0, width: Number(item.width) || 0, thickness: Number(item.thickness) || 0,
            material: item.material || '', color: item.color || '',
            quantity: parseInt(item.quantity) || 1, barcode: item.barcode || '',
            process_note: item.process_note || '', status: '待打包',
          };
          // 备用字段 D1~D20
          for (let i = 1; i <= 20; i++) panelData['d' + i] = item['d' + i] || '';
          await DB.add('panels', panelData);
        }
        importResultCount.value = importItems.value.length;
        importedOrderId.value = orderId;
        importStep.value = 2;
        await addLog('导入板件', `订单 ${importForm.order_no || ''} ${importForm.order_name || ''}，共 ${importItems.value.length} 块`);
        loadOrders();
        scheduleAutoBackup(); // 导入订单后自动备份
      } catch (err) {
        msgError('导入失败: ' + err.message);
      }
    }

    function viewImportedOrder() {
      currentOrder.value = { id: importedOrderId.value };
      openPanels({ id: importedOrderId.value });
    }

    function resetImport() {
      importStep.value = 0;
      importFile.value = null;
      importItems.value = [];
      importErrors.value = [];
      importWarnings.value = [];
      Object.assign(importForm, { order_no: '', order_name: '', customer: '', designer: '', area: '' });
      if (importFileInput.value) importFileInput.value.value = '';
    }

    // ---------- 设置 ----------
    const settingsTab = ref('cardboard');
    const cardboardLength = ref(2500);
    const cardboardWidth = ref(1200);
    const settingMaxLayers = ref(3);
    // 标签打印尺寸（mm）
    const labelWidthMm = ref(100);
    const labelHeightMm = ref(100);
    // 板件标签方向：h=横向75×45（纸卷宽75mm），v=纵向45×75（纸卷宽45mm，标签沿出纸方向长75mm）
    const panelLabelOrient = ref('h');

    async function loadSettings() {
      const list = await DB.getAll('settings');
      list.forEach(s => {
        if (s.key === 'cardboard_length') cardboardLength.value = parseInt(s.value);
        if (s.key === 'cardboard_width') cardboardWidth.value = parseInt(s.value);
        if (s.key === 'max_layers') settingMaxLayers.value = parseInt(s.value);
        if (s.key === 'voice_enabled') voiceEnabled.value = s.value === '1';
        if (s.key === 'voice_template') voiceTemplate.value = s.value || '扫码成功';
        if (s.key === 'auto_backup_enabled') autoBackupEnabled.value = s.value !== '0';
        if (s.key === 'auto_backup_target_label') _lastAutoBkTargetLabel = s.value || '';
        if (s.key === 'label_width_mm') labelWidthMm.value = parseInt(s.value) || 100;
        if (s.key === 'label_height_mm') labelHeightMm.value = parseInt(s.value) || 100;
        if (s.key === 'panel_label_orient') panelLabelOrient.value = s.value === 'v' ? 'v' : 'h';
      });
    }

    // 标签打印设置
    function applyLabelPreset(w, h) {
      labelWidthMm.value = w;
      labelHeightMm.value = h;
    }
    async function saveLabelSettings() {
      const w = parseInt(labelWidthMm.value);
      const h = parseInt(labelHeightMm.value);
      if (!w || w < 20 || w > 300 || !h || h < 20 || h > 300) {
        msgWarning('标签宽高需在 20~300mm 之间');
        return;
      }
      await DB.put('settings', { key: 'label_width_mm', value: String(w), description: '标签宽度(mm)' });
      await DB.put('settings', { key: 'label_height_mm', value: String(h), description: '标签高度(mm)' });
      msgSuccess('标签尺寸已保存');
    }

    // 板件标签方向（横向75×45 / 纵向45×75，跟随打印机纸卷方向）
    async function savePanelLabelOrient() {
      await DB.put('settings', { key: 'panel_label_orient', value: panelLabelOrient.value === 'v' ? 'v' : 'h', description: '板件标签方向 h横向/v纵向' });
      msgSuccess('板件标签方向已保存');
    }

    // 语音播报设置（扫码页开关和设置页共用）
    async function saveVoiceSettings() {
      await DB.put('settings', { key: 'voice_enabled', value: voiceEnabled.value ? '1' : '0', description: '扫码语音播报开关' });
      await DB.put('settings', { key: 'voice_template', value: (voiceTemplate.value || '').trim() || '扫码成功', description: '扫码语音播报模板' });
      msgSuccess('语音播报设置已保存');
    }

    function testVoice() {
      const text = voiceRender(voiceTemplate.value, {
        panel_no: '11392441', panel_name: '门板_左内嵌', area: 'A区',
        length: 778, width: 374, thickness: 18, quantity: 1,
        process_note: '这是示例加工备注，实际播报读取清单中的备注',
      });
      if (!text) { msgWarning('播报内容为空，请填写播报模板'); return; }
      speakText(text);
    }

    async function saveCardboard() {
      await DB.put('settings', { key: 'cardboard_length', value: String(cardboardLength.value), description: '大纸皮长度(mm)' });
      await DB.put('settings', { key: 'cardboard_width', value: String(cardboardWidth.value), description: '大纸皮宽度(mm)' });
      await DB.put('settings', { key: 'max_layers', value: String(settingMaxLayers.value), description: '每捆最大层数' });
      msgSuccess('保存成功');
    }

    // 安全设置：操作员姓名 + 管理密码
    const operatorName = ref('');
    const hasAdminPwd = ref(false);
    const pwdForm = reactive({ old: '', new1: '', new2: '' });
    const logList = ref([]);

    async function loadSecurity() {
      const op = await DB.get('settings', 'operator_name');
      operatorName.value = op ? (op.value || '') : '';
      const p = await DB.get('settings', 'admin_password');
      hasAdminPwd.value = !!p;
    }
    async function saveOperator() {
      await DB.put('settings', { key: 'operator_name', value: (operatorName.value || '').trim(), description: '操作员姓名' });
      msgSuccess('已保存');
    }
    async function saveAdminPwd() {
      if ((pwdForm.new1 || '').length < 4) { msgWarning('新密码至少4位'); return; }
      if (pwdForm.new1 !== pwdForm.new2) { msgWarning('两次输入的新密码不一致'); return; }
      if (hasAdminPwd.value) {
        const p = await DB.get('settings', 'admin_password');
        if (!p || hashPwd(pwdForm.old) !== p.value) { msgError('原密码不正确'); return; }
      }
      await DB.put('settings', { key: 'admin_password', value: hashPwd(pwdForm.new1), description: '管理密码哈希' });
      pwdForm.old = pwdForm.new1 = pwdForm.new2 = '';
      hasAdminPwd.value = true;
      await addLog('修改管理密码', '');
      msgSuccess('管理密码已保存');
    }
    async function resetAdminPwd() {
      if (!await myConfirm('确定要清除原密码吗？清除后可直接设置新密码，不需要原密码。', '忘记密码')) return;
      await DB.delete('settings', 'admin_password');
      hasAdminPwd.value = false;
      pwdForm.old = pwdForm.new1 = pwdForm.new2 = '';
      await addLog('清除管理密码', '通过忘记密码功能重置');
      msgSuccess('已清除原密码，请直接输入新密码并点击"设置密码"');
    }
    async function loadLogs() {
      const list = await DB.getAll('logs');
      list.sort((a, b) => new Date(b.time) - new Date(a.time));
      logList.value = list.slice(0, 200);
    }
    async function clearLogs() {
      if (!await myConfirm('确定清空所有操作日志吗？', '提示')) return;
      if (!await askAdminPassword('清空操作日志')) return;
      await DB.clear('logs');
      logList.value = [];
      msgSuccess('已清空');
    }

    // 模板编辑
    const templateDialog = reactive({ visible: false, id: null, name: '', is_default: 0, columns: [] });
    const DEFAULT_COLUMN_DEFS = [
      { field: 'panel_no', label: '板件编号', required: false },
      { field: 'panel_name', label: '板件名称', required: false },
      { field: 'area', label: '区域', required: false },
      { field: 'length', label: '长', required: true },
      { field: 'width', label: '宽', required: true },
      { field: 'thickness', label: '厚', required: true },
      { field: 'material', label: '材质', required: false },
      { field: 'color', label: '颜色', required: false },
      { field: 'quantity', label: '数量', required: false },
      { field: 'barcode', label: '条形码', required: false },
      { field: 'process_note', label: '加工备注', required: false },
    ];
    for (let i = 1; i <= 20; i++) DEFAULT_COLUMN_DEFS.push({ field: 'd' + i, label: 'D' + i, required: false });

    function openTemplateDialog(row) {
      if (row) {
        const cols = (row.config && row.config.columns) || {};
        templateDialog.columns = DEFAULT_COLUMN_DEFS.map(c => ({
          ...c, excelLabel: (cols[c.field] && cols[c.field].label) || c.label,
          required: cols[c.field] ? !!cols[c.field].required : c.required,
        }));
        Object.assign(templateDialog, { visible: true, id: row.id, name: row.name, is_default: row.is_default });
      } else {
        templateDialog.columns = DEFAULT_COLUMN_DEFS.map(c => ({ ...c, excelLabel: c.label }));
        Object.assign(templateDialog, { visible: true, id: null, name: '', is_default: 0 });
      }
    }

    async function saveTemplate() {
      const config = { sheet_name: 0, header_row: 0, columns: {} };
      templateDialog.columns.forEach(c => {
        config.columns[c.field] = {
          label: c.excelLabel || c.label, required: c.required,
          type: ['length', 'width', 'thickness', 'quantity'].includes(c.field) ? 'number' : 'string',
          default: c.field === 'quantity' ? 1 : '',
        };
      });
      if (templateDialog.is_default === 1) {
        templates.value.forEach(async t => {
          if (t.is_default === 1 && t.id !== templateDialog.id) {
            t.is_default = 0;
            await DB.put('templates', t);
          }
        });
      }
      if (templateDialog.id) {
        await DB.put('templates', { id: templateDialog.id, name: templateDialog.name, is_default: templateDialog.is_default, config });
      } else {
        await DB.add('templates', { name: templateDialog.name, is_default: templateDialog.is_default, config });
      }
      msgSuccess('保存成功');
      templateDialog.visible = false;
      loadTemplates();
    }

    async function removeTemplate(row) {
      if (!await myConfirm(`确定删除模板 "${row.name}" 吗？`, '提示')) return;
      await DB.delete('templates', row.id);
      msgSuccess('删除成功');
      loadTemplates();
    }

    // ---------- 桌面版模式（desktop/server.ps1 本地服务托管，URL 带 desk=1） ----------
    // 与网页版的区别：自动备份由本地服务直接写入固定文件（一次配置永久生效，无弹窗、无需每天点）；
    // 页面心跳保活，关闭页面服务自动退出；换机双击启动时可一键恢复备份文件中的数据。
    const _deskQuery = new URLSearchParams(location.search);
    const deskMode = _deskQuery.get('desk') === '1';
    const deskToken = _deskQuery.get('t') || '';
    const deskBackupDir = ref('');
    const changingBackupDir = ref(false);
    const backupDirInput = ref('');
    const lastBackupAt = ref(''); // 顶栏显示的"上次备份 HH:mm:ss"
    let _backupFailWarnAt = 0;   // 备份失败红色提示节流（60秒内最多一次）
    let _deskHeartbeat = null;

    async function deskApi(path, opts) {
      const sep = path.includes('?') ? '&' : '?';
      const res = await fetch(path + sep + 't=' + encodeURIComponent(deskToken), opts || {});
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res;
    }

    async function deskInit() {
      // 心跳必须最先启动：即使后面的恢复确认框长时间没人点，也要保活，避免本地服务误判退出
      try { sessionStorage.removeItem('__desk_reloading'); } catch (e) { /* 忽略 */ }
      // 刚执行过"从备份恢复"并自动刷新：数据与备份天然一致，跳过冲突裁决，直接把时间戳刷新同步一次
      let justRestored = false;
      try { if (sessionStorage.getItem('__desk_restored') === '1') { justRestored = true; sessionStorage.removeItem('__desk_restored'); } } catch (e) { /* 忽略 */ }
      _deskHeartbeat = setInterval(() => { deskApi('/api/heartbeat').catch(() => {}); }, 5000);
      window.addEventListener('beforeunload', () => {
        try {
          // 本程序主动刷新（如恢复数据后）不算关闭，跳过退出信号，让新页面无缝重连
          if (sessionStorage.getItem('__desk_reloading') === '1') return;
          navigator.sendBeacon('/api/bye?t=' + encodeURIComponent(deskToken));
        } catch (e) { /* 忽略 */ }
      });
      try {
        const cfg = await (await deskApi('/api/config')).json();
        deskBackupDir.value = cfg.backupDir || '';
        // 顶栏"上次备份"初始值：取本机上次成功同步时间
        try {
          const ls = await DB.get('settings', 'desktop_last_sync');
          if (ls && ls.value) lastBackupAt.value = new Date(Number(ls.value)).toLocaleTimeString('zh-CN', { hour12: false });
        } catch (e0) { /* 忽略 */ }
        if (justRestored) {
          await DB.put('settings', { key: 'desktop_last_sync', value: String(Date.now()), description: '桌面版上次与备份位置同步时间(毫秒)' });
          scheduleAutoBackup(true);
          return;
        }
        const orders = await DB.getAll('orders');
        const remoteTs = Date.parse(cfg.backupExportedAt || '') || 0;
        const syncRec = await DB.get('settings', 'desktop_last_sync');
        const lastSync = (syncRec && syncRec.value) ? Number(syncRec.value) : 0;

        async function deskDoRestore() {
          const r = await deskApi('/api/backup-read');
          const backup = await r.json();
          if (!backup || !backup.data) { msgError('备份文件无法读取，已取消恢复'); return false; }
          await DB.importAll(backup);
          await DB.put('settings', { key: 'desktop_last_sync', value: String(Date.now()), description: '桌面版上次与备份位置同步时间(毫秒)' });
          await addLog('恢复备份', '桌面版启动时恢复');
          msgSuccess('历史数据已恢复，正在刷新...');
          try { sessionStorage.setItem('__desk_restored', '1'); sessionStorage.setItem('__desk_reloading', '1'); } catch (e) { /* 忽略 */ }
          setTimeout(() => location.reload(), 1200);
          return true;
        }

        if (cfg.hasBackup && !orders.length) {
          // 换机/首次使用：本机没有任何订单，但备份位置里已有备份文件 → 一键恢复
          if (await myConfirm(
            '在自动备份位置发现历史打包数据：\n' + (cfg.backupDir || '') + '\\' + (cfg.backupFile || '') +
            '\n\n是否立即恢复全部订单和打包记录到本机？（点"取消"则作为全新软件使用）', '发现历史备份')) {
            await deskDoRestore();
          } else {
            await DB.put('settings', { key: 'desktop_last_sync', value: String(Date.now()), description: '桌面版上次与备份位置同步时间(毫秒)' });
            scheduleAutoBackup(true);
          }
        } else if (cfg.hasBackup && orders.length > 0 && remoteTs > lastSync + 30000) {
          // 两边都有数据、且备份位置比本机上次同步更新（换机/云盘被另一台电脑更新过）：
          // 必须人工裁决，禁止本机旧数据静默覆盖新备份
          const timeStr = new Date(remoteTs).toLocaleString('zh-CN', { hour12: false });
          const useRemote = await myConfirm(
            '自动备份位置里的数据比本机更新（备份时间：' + timeStr + '）：\n' + (cfg.backupDir || '') + '\\' + (cfg.backupFile || '') +
            '\n\n这通常发生在更换电脑，或U盘/云盘里是另一台电脑刚更新的数据。\n\n' +
            '点"确定"：以备份位置的数据为准，恢复到本机（本机当前数据将被替换，被覆盖前的旧文件会自动留存在备份位置的 backup-history 文件夹里）；\n' +
            '点"取消"：以本机当前数据为准，并把本机数据上传覆盖到备份位置。', '检测到更新的备份');
          if (useRemote) {
            await deskDoRestore();
          } else {
            await DB.put('settings', { key: 'desktop_last_sync', value: String(Date.now()), description: '桌面版上次与备份位置同步时间(毫秒)' });
            scheduleAutoBackup(true); // 用户明确选择以本机为准，允许上传覆盖
          }
        } else {
          // 无备份（首份）或本机即为最新：正常同步
          if (!cfg.hasBackup) {
            await DB.put('settings', { key: 'desktop_last_sync', value: String(Date.now()), description: '桌面版上次与备份位置同步时间(毫秒)' });
          }
          scheduleAutoBackup(true);
        }
      } catch (e) { console.warn('桌面服务连接失败', e); }
    }

    // 更改自动备份位置：让本地服务弹原生文件夹选择框，选完立即生效并把本机数据写入新位置
    async function changeBackupDir() {
      if (!deskMode) return;
      if (!await myConfirm(
        '接下来会弹出一个文件夹选择窗口（可能被本窗口挡住，留意屏幕中间/任务栏）。\n\n' +
        '选定后立即生效：本机数据会立刻写入新位置，以后每打完一捆自动保存到那里。', '更改自动备份位置')) return;
      changingBackupDir.value = true;
      try {
        const cfg = await (await deskApi('/api/pick-dir', { method: 'POST' })).json();
        if (!cfg || !cfg.ok) {
          if (cfg && cfg.cancelled) { msgWarning('已取消，备份位置未改变'); return; }
          msgError('更改失败：' + ((cfg && cfg.error) || '未知原因'));
          return;
        }
        await applyNewBackupDir(cfg, true);
      } catch (e) {
        msgError('更改失败：' + (e && e.message ? e.message : e));
      } finally {
        changingBackupDir.value = false;
      }
    }

    // 设置弹窗输入的路径直接生效（跳过"是否弹原生对话框"的判断，用于 UNC 网络盘场景）
    async function setBackupDirManual() {
      if (!deskMode) return;
      const raw = (backupDirInput.value || '').trim();
      if (!raw) { msgWarning('请先粘贴或输入完整路径（例如 \\\\Server\\生产作业单 或 Z:\\备份）'); return; }
      changingBackupDir.value = true;
      try {
        // 把反斜杠转义成 JSON 友好的形式，但保留 UNC 前缀 \\server 不变
        const escaped = raw.replace(/\\/g, '\\\\');
        const resp = await deskApi('/api/set-dir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: raw }) });
        const cfg = await resp.json();
        if (!cfg || !cfg.ok) { msgError('路径无效：' + ((cfg && cfg.error) || '请检查路径是否拼写正确、网络盘是否已连接')); return; }
        await applyNewBackupDir(cfg, false);
      } catch (e) {
        msgError('验证失败：' + (e && e.message ? e.message : '请检查服务是否正常'));
      } finally {
        changingBackupDir.value = false;
      }
    }

    // 更改备份位置后复用的收尾：写日志 → 检查新位置已有备份 → 覆盖确认 → runAutoBackup
    async function applyNewBackupDir(cfg, silentOk) {
      const oldDir = deskBackupDir.value;
      deskBackupDir.value = cfg.backupDir || '';
      if (oldDir === deskBackupDir.value) { msgSuccess('备份位置未变化'); return; }
      await addLog('更改备份位置', (oldDir || '(空)') + ' → ' + deskBackupDir.value);

      if (cfg.hasBackup) {
        const fname = cfg.backupFile || '打包软件数据备份.json';
        const t = cfg.backupExportedAt ? new Date(cfg.backupExportedAt).toLocaleString('zh-CN', { hour12: false }) : '未知时间';
        const overwrite = await myConfirm(
          '新位置已有一份备份文件（时间：' + t + '）：\n' + deskBackupDir.value + '\\' + fname +
          '\n\n点"确定"：用本机当前数据覆盖它（该位置原文件会自动进 backup-history 文件夹，可找回）；\n' +
          '点"取消"：本次不写入，保留新位置原有备份（下次启动时会弹窗让你选用哪一边的数据）。', '新位置已有备份');
        if (!overwrite) { msgWarning('备份位置已切换，但未写入本机数据'); return; }
      }
      await DB.put('settings', { key: 'desktop_last_sync', value: String(Date.now()), description: '桌面版上次与备份位置同步时间(毫秒)' });
      await runAutoBackup();
      msgSuccess('备份位置已改为：' + deskBackupDir.value + '（本机数据已写入）');
      backupDirInput.value = ''; // 清空输入框
    }

    // ---------- 备份与恢复（手动 + 自动） ----------
    // ---------- 自动备份（双保险，工人零操作） ----------
    // 网页版保险1：数据变动后自动覆盖写入用户选定的固定文件（WPS云盘同步文件夹/U盘里的同一个json，不产生副本）
    // 网页版保险2：浏览器下载文件夹自动留带日期的快照（每天首次 + 距上次超过60分钟），防浏览器数据被清理
    // 桌面版：改由本地服务直接写固定文件（见 deskMode 分支），一次配置永久生效
    const autoBackupEnabled = ref(true);
    const autoBackupTargetName = ref('');   // 本次会话已选的外部备份文件名；空=本次还没选
    const fsAccessSupported = typeof window.showSaveFilePicker === 'function';
    let _autoBackupHandle = null;
    let _autoBackupTimer = null;
    let _lastAutoBkTargetLabel = '';
    const AUTO_BK_META_KEY = LS_PREFIX + 'auto_bk_meta';

    function autoBkMetaGet() {
      try { return JSON.parse(localStorage.getItem(AUTO_BK_META_KEY) || '{}'); }
      catch (e) { return {}; }
    }
    function autoBkMetaSet(m) {
      try { localStorage.setItem(AUTO_BK_META_KEY, JSON.stringify(m)); } catch (e) { /* 忽略 */ }
    }

    // 数据有变动时调用：防抖合并连续操作，2.5秒后执行一次备份
    function scheduleAutoBackup(immediate) {
      if (!autoBackupEnabled.value) return;
      if (_autoBackupTimer) clearTimeout(_autoBackupTimer);
      _autoBackupTimer = setTimeout(() => { _autoBackupTimer = null; runAutoBackup(); }, immediate ? 300 : 2500);
    }

    async function runAutoBackup() {
      // 桌面版：本地服务直接写入固定备份文件，无浏览器下载/权限弹窗
      if (deskMode) {
        try {
          const data = await DB.exportAll();
          await deskApi('/api/backup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
          });
          lastBackupAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false });
          // 记录同步时间点：之后若备份位置被另一台电脑更新（remoteTs 更新），启动时会弹窗让用户裁决
          try { await DB.put('settings', { key: 'desktop_last_sync', value: String(Date.now()), description: '桌面版上次与备份位置同步时间(毫秒)' }); } catch (e2) { /* 忽略 */ }
        } catch (e) {
          console.warn('自动备份失败（备份位置可能不可用，如网络盘断开/U盘被拔出）', e);
          // 失败必须让工人看见（原来只写 console，网络盘断了谁都不知道），红色提示60秒内最多弹一次
          const now = Date.now();
          if (now - _backupFailWarnAt > 60000) {
            _backupFailWarnAt = now;
            msgError('⚠️ 自动备份失败：备份位置不可写（网络盘可能断开）。数据仍保存在本机，请检查网络盘后重试');
          }
        }
        return;
      }
      try {
        const data = await DB.exportAll();
        // 保险1：固定文件覆盖写（WPS云盘/U盘）
        if (_autoBackupHandle) {
          try {
            const perm = await _autoBackupHandle.queryPermission({ mode: 'readwrite' });
            if (perm === 'prompt') await _autoBackupHandle.requestPermission({ mode: 'readwrite' });
            const w = await _autoBackupHandle.createWritable();
            await w.write(JSON.stringify(data, null, 2));
            await w.close();
          } catch (e) {
            // U盘被拔出/文件被占用等：外部这份本次跳过，本地快照照常
            console.warn('外部备份写入失败', e);
          }
        }
        // 保险2：本地下载快照（每天第一次 + 每60分钟最多一次，避免文件堆积）
        const now = Date.now();
        const today = new Date().toISOString().slice(0, 10);
        const meta = autoBkMetaGet();
        if (meta.date !== today || now - (meta.ts || 0) > 3600000) {
          downloadBackup(data);
          autoBkMetaSet({ date: today, ts: now });
        }
      } catch (e) { console.warn('自动备份失败', e); }
    }

    // 选择外部固定备份文件（建议选在WPS云盘同步文件夹或U盘）
    async function pickAutoBackupFile() {
      if (!fsAccessSupported) {
        msgError('当前浏览器不支持指定备份位置，请改用 Chrome 或 Edge 打开软件');
        return;
      }
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: '打包软件数据备份.json',
          types: [{ description: 'JSON 备份文件', accept: { 'application/json': ['.json'] } }],
        });
        _autoBackupHandle = handle;
        autoBackupTargetName.value = handle.name;
        _lastAutoBkTargetLabel = handle.name;
        await DB.put('settings', { key: 'auto_backup_target_label', value: handle.name, description: '上次自动备份目标文件名' });
        msgSuccess('已启用自动备份：数据变动后自动写入「' + handle.name + '」');
        runAutoBackup(); // 立即写第一份
      } catch (e) { /* 用户点了取消，不提示 */ }
    }

    async function toggleAutoBackup(v) {
      autoBackupEnabled.value = v;
      await DB.put('settings', { key: 'auto_backup_enabled', value: v ? '1' : '0', description: '自动备份开关' });
      if (v) { msgSuccess('自动备份已开启'); scheduleAutoBackup(true); }
      else msgSuccess('自动备份已关闭');
    }

    async function doBackup() {
      const data = await DB.exportAll();
      downloadBackup(data);
      msgSuccess('备份文件已导出');
    }

    function triggerBackupInput() {
      if (backupInput.value) backupInput.value.click();
    }

    async function doRestore(e) {
      const file = e.target.files[0];
      if (!file) return;
      if (!await myConfirm('恢复备份将覆盖当前所有数据，确定继续吗？', '警告')) { e.target.value = ''; return; }
      if (!await askAdminPassword('恢复备份将覆盖当前所有数据')) { e.target.value = ''; return; }
      try {
        const backup = await readBackupFile(file);
        if (!backup.data) throw new Error('备份文件格式不正确');
        await DB.importAll(backup);
        await addLog('恢复备份', file.name);
        msgSuccess('恢复成功，正在刷新...');
        setTimeout(() => location.reload(), 1000);
      } catch (err) {
        msgError('恢复失败: ' + err.message);
      }
      e.target.value = '';
    }

    // ---------- 页面跳转 ----------
    async function openPanels(row) {
      currentOrder.value = await DB.get('orders', row.id);
      view.value = 'panels';
      loadPanels();
    }
    async function openPacking(row) {
      currentOrder.value = await DB.get('orders', row.id);
      view.value = 'packing';
      loadPackingData();
    }
    async function openLabels(row) {
      currentOrder.value = await DB.get('orders', row.id);
      view.value = 'labels';
      loadLabelsData();
    }
    async function openScan(row) {
      activeMenu.value = 'scan';
      view.value = 'scan';
      scanOrderId.value = row.id;
      await enterScanView();
    }
    function goOrders() { view.value = 'orders'; activeMenu.value = 'orders'; loadOrders(); }

    // ---------- 料单预处理 ----------
    const preProcess = reactive({ step: 0, rows: [], fileName: '', orderNo: '', batchMaterial: '',
      meta: { d5: '', d6: '', d7: '', d8: '' } });
    const preProcessPaintCount = computed(() => preProcess.rows.filter(r => r._cat === 'paint').length);
    const preProcessMaterials = computed(() => [...new Set(preProcess.rows.map(r => r.material || ''))].filter(Boolean));

    function onPreProcessFile(file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const wb = XLSX.read(e.target.result, { type: 'array' });
          const sheet = wb.Sheets[wb.SheetNames[0]];
          const parsed = parseRawMaterialList(sheet);
          if (!parsed || !parsed.rows || parsed.rows.length === 0) {
            msgError('未识别到板件数据，请检查文件格式');
            return;
          }
          // 从文件名提取订单号
          const fn = file.name.replace(/\.xlsx?$/i, '');
          preProcess.fileName = fn;
          preProcess.orderNo = fn;
          preProcess.rows = parsed.rows;
          preProcess.meta = parsed.meta;
          preProcess.step = 1;
          const got = [parsed.meta.d5, parsed.meta.d6, parsed.meta.d7, parsed.meta.d8].filter(Boolean).length;
          msgSuccess(`识别到 ${parsed.rows.length} 块板件，已自动分配` + (got === 4 ? '；订单信息已读取' : got > 0 ? `；已读取 ${got}/4 项订单信息` : '；未读到订单表头信息（D5~D8 将为空）'));
        } catch (err) {
          msgError('文件解析失败：' + err.message);
        }
      };
      reader.readAsArrayBuffer(file.raw);
    }

    // 从拆单 Excel 表头说明行提取订单信息（冒号后的内容）：
    // D5←项目地址(A2) D6←工厂单号(H2) D7←客户名称(A3) D8←设计师(O2)
    // 合并单元格的值在左上角单元格，SheetJS 读出来与肉眼位置一致。
    function extractRawMeta(json) {
      const meta = { d5: '', d6: '', d7: '', d8: '' };
      const rules = [
        ['d5', ['项目地址', '项目名称', '工程地址']],
        ['d6', ['工厂单号', '订单编号', '工厂编号']],
        ['d7', ['客户名称', '客户']],
        ['d8', ['设计师', '设计']],
      ];
      const afterColon = (s) => {
        s = String(s == null ? '' : s).trim();
        const m = s.match(/[:：]([\s\S]*)$/);
        return m ? m[1].trim() : '';
      };
      const scanRows = Math.min(json.length, 8);
      for (let i = 0; i < scanRows; i++) {
        const row = json[i] || [];
        for (let j = 0; j < row.length; j++) {
          const cell = String(row[j] == null ? '' : row[j]).trim();
          if (!cell || !/[:：]/.test(cell)) continue;
          for (const [field, labels] of rules) {
            if (meta[field]) continue;
            if (labels.some(l => cell.startsWith(l))) {
              const v = afterColon(cell);
              if (v) meta[field] = v;
            }
          }
        }
      }
      return meta;
    }

    // 解析原始拆单 Excel：自动找表头行、提取板件数据、终止于汇总行
    // 返回 { rows: 板件行(含 d5~d8 订单信息), meta: 表头订单信息 }
    function parseRawMaterialList(sheet) {
      const json = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
      if (!json || json.length === 0) return { rows: [], meta: { d5: '', d6: '', d7: '', d8: '' } };
      const meta = extractRawMeta(json);
      // 找列头行：包含"板号"的行
      let headerRowIdx = -1;
      let colMap = {};
      for (let i = 0; i < Math.min(json.length, 20); i++) {
        const row = json[i];
        for (let j = 0; j < row.length; j++) {
          const cell = String(row[j] || '').trim();
          if (cell === '板号' || cell === '板件编号') {
            headerRowIdx = i;
            break;
          }
        }
        if (headerRowIdx >= 0) break;
      }
      if (headerRowIdx < 0) return { rows: [], meta };
      // 建立列名→索引映射
      const headers = json[headerRowIdx];
      for (let j = 0; j < headers.length; j++) {
        const h = String(headers[j] || '').trim();
        if (h) colMap[h] = j;
      }
      // 列名别名映射
      const getCol = (names) => {
        for (const n of names) if (colMap[n] !== undefined) return colMap[n];
        return -1;
      };
      const iNo = getCol(['板号', '板件编号']);
      const iName = getCol(['名称', '板件名称']);
      const iRoom = getCol(['房间', '区域']);
      const iCabinet = getCol(['柜体', '柜号']);
      const iMat = getCol(['板件类型', '材质']);
      const iColor = getCol(['颜色']);
      const iHt = getCol(['成品高度', '长', '高度']);
      const iWd = getCol(['成品宽度', '宽', '宽度']);
      const iQty = getCol(['数量/块', '数量']);
      const iBarcode = getCol(['标签条码', '条形码', '条码']);
      const iEdge = getCol(['封边']);
      const iHole = getCol(['打孔开槽']);
      const iSpecial = getCol(['特殊工艺']);
      const iRemark = getCol(['备注']);
      const rows = [];
      for (let i = headerRowIdx + 1; i < json.length; i++) {
        const r = json[i];
        const no = String(r[iNo] || '').trim();
        const mat = iMat >= 0 ? String(r[iMat] || '').trim() : '';
        // 终止条件：板号为空且材质包含汇总关键词
        if (!no && /小计|合计|汇总|封边/.test(mat)) break;
        // 跳过完全空行
        if (!no && !mat) continue;
        // 提取厚度：从材质名开头提取数字
        let thickness = '';
        const tm = mat.match(/^(\d+(?:\.\d+)?)/);
        if (tm) thickness = tm[1];
        const row = {
          panel_no: no,
          panel_name: iName >= 0 ? String(r[iName] || '').trim() : '',
          area: iRoom >= 0 ? String(r[iRoom] || '').trim() : '',
          length: iHt >= 0 ? String(r[iHt] || '').trim() : '',
          width: iWd >= 0 ? String(r[iWd] || '').trim() : '',
          thickness: thickness,
          material: mat,
          color: iColor >= 0 ? String(r[iColor] || '').trim() : '',
          quantity: iQty >= 0 ? String(r[iQty] || '1').trim() : '1',
          barcode: iBarcode >= 0 ? String(r[iBarcode] || '').trim() : '',
          process_note: iEdge >= 0 ? String(r[iEdge] || '').trim() : '',
          d1: iHole >= 0 ? String(r[iHole] || '').trim() : '',
          d2: iSpecial >= 0 ? String(r[iSpecial] || '').trim() : '',
          d3: iRemark >= 0 ? String(r[iRemark] || '').trim() : '',
          d4: iCabinet >= 0 ? String(r[iCabinet] || '').trim() : '',
          // 订单表头信息（每行相同，导入时取任意一行即可填充订单）
          d5: meta.d5, d6: meta.d6, d7: meta.d7, d8: meta.d8,
        };
        // 自动分配材质类别
        row._cat = autoAssignCategory(mat);
        rows.push(row);
      }
      return { rows, meta };
    }

    // 自动分配：免漆→laminate，木皮/混油→paint，其他→laminate（默认）
    function autoAssignCategory(material) {
      const m = (material || '').toLowerCase();
      if (m.includes('免漆')) return 'laminate';
      if (m.includes('木皮') || m.includes('混油')) return 'paint';
      return 'laminate'; // 默认免漆
    }

    function preProcessAssignAll(cat) {
      preProcess.rows.forEach(r => { r._cat = cat; });
    }

    function preProcessBatchAssign(matName) {
      if (!matName) return;
      // 弹选择：油漆还是免漆
      const doAssign = (cat) => {
        preProcess.rows.forEach(r => {
          if (r.material === matName) r._cat = cat;
        });
        preProcess.batchMaterial = '';
      };
      // 用 ElMessageBox 风格——这里简化用 myConfirm 不可行（它是 yes/no），直接用 Element Plus
      ElementPlus.ElMessageBox.confirm(
        `将所有材质为「${matName}」的板件分配到哪个打包线？`,
        '批量分配',
        { confirmButtonText: '油漆', cancelButtonText: '免漆', distinguishCancelAndClose: true }
      ).then(() => doAssign('paint')).catch((action) => {
        if (action === 'cancel') doAssign('laminate');
      });
    }

    // 清理板件名称：去重 + 去所有 _/@/- + 去独立的 01（不误伤 0202/3232 等有用编号）
    function cleanPanelName(s) {
      if (!s) return '';
      s = String(s).trim();
      // 1. 去重：检测 "X-X" 结构（"-" 前后内容相同），去掉重复部分和中间的 "-"
      const dashIdx = s.indexOf('-');
      if (dashIdx > 0) {
        const left = s.substring(0, dashIdx);
        const rightFull = s.substring(dashIdx + 1);
        if (rightFull.startsWith(left)) {
          s = left + rightFull.substring(left.length);
        }
      }
      // 2. 去掉所有 _ 符号
      s = s.replace(/_/g, '');
      // 3. 去掉所有 @ 符号
      s = s.replace(/@/g, '');
      // 4. 去掉所有 - 符号
      s = s.replace(/-/g, '');
      // 5. 去掉所有 "单开门"（开门属性冗余，车间不需要；"双开门"保留）
      s = s.replace(/单开门/g, '');
      // 6. 去掉独立的 "01"（前后不是数字，避免误伤 0202/3232 这类有用编号）
      s = s.replace(/(?<!\d)01(?!\d)/g, '');
      return s.trim();
    }

    function exportPreProcessed() {
      const paintRows = preProcess.rows.filter(r => r._cat === 'paint');
      const laminateRows = preProcess.rows.filter(r => r._cat === 'laminate');
      const headers = ['板件编号', '板件名称', '区域', '长', '宽', '厚', '材质', '颜色', '数量', '条形码', '加工备注', 'D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'];
      const fields = ['panel_no', 'panel_name', 'area', 'length', 'width', 'thickness', 'material', 'color', 'quantity', 'barcode', 'process_note', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8'];
      // 板件名称前加柜体名（原始文件D列），然后统一清理
      const displayName = (r) => {
        const cab = (r.d4 || '').trim();
        const name = (r.panel_name || '').trim();
        let combined = name;
        if (cab && !name.startsWith(cab + '-')) {
          combined = cab + '-' + name;
        }
        return cleanPanelName(combined);
      };
      const baseName = preProcess.orderNo || '料单';
      let count = 0;
      if (paintRows.length > 0) {
        const aoa = [headers, ...paintRows.map(r => fields.map(f => f === 'panel_name' ? displayName(r) : (r[f] || '')))];
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '油漆');
        XLSX.writeFile(wb, `${baseName}_油漆.xlsx`);
        count++;
      }
      if (laminateRows.length > 0) {
        const aoa = [headers, ...laminateRows.map(r => fields.map(f => f === 'panel_name' ? displayName(r) : (r[f] || '')))];
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, '免漆');
        XLSX.writeFile(wb, `${baseName}_免漆.xlsx`);
        count++;
      }
      if (count > 0) {
        msgSuccess(`已导出 ${count} 个文件到下载文件夹`);
        preProcess.step = 0;
        preProcess.rows = [];
      } else {
        msgError('没有可导出的数据');
      }
    }

    // ---------- 文件选择绑定 ----------
    watch(importFile, () => {});

    onMounted(async () => {
      await initDB();
      await initDefaults();
      // 启动时清除上次会话遗留的"扫码中"标记（扫码记录不落库，重新扫码会再次标记）
      try {
        const all = await DB.getAll('orders');
        for (const o of all) {
          if (o.scan_started === 1) { o.scan_started = 0; await DB.put('orders', o); }
        }
      } catch (e) { /* 忽略 */ }
      await loadOrders();
      await loadTemplates();
      await loadSettings();
      // 桌面版：连接本地服务（首次自动恢复、心跳保活、启动即备份）；网页版：启动后自动留一份当日快照
      if (deskMode) {
        deskInit();
      } else if (autoBackupEnabled.value) {
        setTimeout(() => runAutoBackup(), 3000);
      }
    });

    return {
      view, activeMenu, pageTitle, navigate, formatDate,
      confirmState, confirmResolve, toasts,
      pwdDialog, cancelPwdDialog, confirmPwdDialog,
      recycleList, recycleDialog, openRecycle, restoreRecycleRow, purgeRecycleRow,
      loadOrders,
      orders, orderFilter, filteredOrders, orderPage, orderPageTotalPages, orderPageRows, handleOrderDropdownCommand, currentOrder, orderDialog,
      openOrderDialog, saveOrder, removeOrder, unlockOrder, relockOrder, viewFullOrder, fullOrderView,
      toggleHardwareDone, packRemarkDialog, openPackRemarkDialog, savePackRemark,
      panels, panelDialog, openPanelDialog, savePanel, removePanel, printPanelLabel, printAllPanelLabels,
      panelFilter, panelFilterField, panelStatusFilter,
      bundles, bundleItemsMap, panelMap, selectedPanels, packingMaxLayers, manualBundleDialog,
      pendingPanels, panelsShown, pendingShown, packingRecentBundles, labelsShownBundles, filteredLabelBundles, doAutoBundle, openManualBundle, doManualBundle, removeBundle,
      editBundleDialog, openEditBundle, removeBundleItem, addPanelToBundle, editBundleItemsShown, editBundlePendingShown,
      orderSummary, labelDetail, viewLabel, printLabel, printAllLabels, doExportPackingList, doExportPanels, labelFilter,
      templates, importStep, importFile, importFileInput, backupInput, importItems, importErrors, importWarnings, importResultCount, importForm,
      doPreviewImport, doConfirmImport, checkDupBarcodesAndConfirm, viewImportedOrder, resetImport, handleImportFileChange, isDraggingImport, onImportDrop,
      // 扫码打包
      scanOrderId, scanCode, scanInput, scanEntries, scanPacker,
      scanFlash, scanOrder, scanPendingPanels, scanPendingShown, scanRecentBundles, scanTotalCount, scanEntryPanels, scanEntryCount, clickScanPanel,
      // 高级筛选
      SCAN_FILTER_FIELDS, scanConditions, scanLogic, scanFieldMeta, scanOpsFor, addScanCond, removeScanCond, resetScanConds,
      onScanOrderChange, onScanEnter, removeScanEntry, clearScanEntries, bulkScanFiltered, finishScanBundle, focusScanInput,
      settingsTab, cardboardLength, cardboardWidth, settingMaxLayers, saveCardboard,
      labelWidthMm, labelHeightMm, applyLabelPreset, saveLabelSettings,
      panelLabelOrient, savePanelLabelOrient,
      voiceEnabled, voiceTemplate, saveVoiceSettings, testVoice,
      operatorName, hasAdminPwd, pwdForm, saveOperator, saveAdminPwd, resetAdminPwd, logList, loadLogs, clearLogs,
      templateDialog, openTemplateDialog, saveTemplate, removeTemplate,
      doBackup, doRestore, triggerBackupInput,
      deskMode, deskBackupDir, changeBackupDir, changingBackupDir, backupDirInput, setBackupDirManual, lastBackupAt,
      autoBackupEnabled, autoBackupTargetName, fsAccessSupported, pickAutoBackupFile, toggleAutoBackup,
      openPanels, openPacking, openLabels, openScan, goOrders,
      preProcess, preProcessPaintCount, preProcessMaterials, onPreProcessFile, preProcessAssignAll, preProcessBatchAssign, exportPreProcessed,
    };
  },
});

app.use(ElementPlus);
app.mount('#app');
