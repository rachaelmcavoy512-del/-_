// IndexedDB 数据访问层（含 localStorage 降级，保证 file:// 双击环境也能可靠存数据）
const DB_NAME = 'DabaoDB';
const DB_VERSION = 2;
const STORES = ['orders', 'panels', 'bundles', 'bundle_items', 'settings', 'templates', 'recycle', 'logs'];
const KEY_PATHS = { settings: 'key' }; // 其余 store 主键均为 id（自增）
const LS_PREFIX = 'DabaoLS:';
let _db = null;

// ============ IndexedDB 后端 ============
function openIDB() {
  return new Promise((resolve, reject) => {
    if (_db) return resolve(_db);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('orders')) {
        const s = db.createObjectStore('orders', { keyPath: 'id', autoIncrement: true });
        s.createIndex('order_no', 'order_no', { unique: false });
      }
      if (!db.objectStoreNames.contains('panels')) {
        const s = db.createObjectStore('panels', { keyPath: 'id', autoIncrement: true });
        s.createIndex('order_id', 'order_id', { unique: false });
      }
      if (!db.objectStoreNames.contains('bundles')) {
        const s = db.createObjectStore('bundles', { keyPath: 'id', autoIncrement: true });
        s.createIndex('order_id', 'order_id', { unique: false });
      }
      if (!db.objectStoreNames.contains('bundle_items')) {
        const s = db.createObjectStore('bundle_items', { keyPath: 'id', autoIncrement: true });
        s.createIndex('bundle_id', 'bundle_id', { unique: false });
        s.createIndex('panel_id', 'panel_id', { unique: false });
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('templates')) {
        const s = db.createObjectStore('templates', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('recycle')) {
        db.createObjectStore('recycle', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('logs')) {
        const s = db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
        s.createIndex('time', 'time', { unique: false });
      }
    };
    req.onsuccess = (e) => { _db = e.target.result; resolve(_db); };
    req.onerror = (e) => reject(e.target.error);
  });
}

function idbTx(storeName, mode = 'readonly') {
  return openIDB().then(db => db.transaction(storeName, mode).objectStore(storeName));
}

function reqToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// 将 Vue 响应式 Proxy 等转为可被 IndexedDB 结构化克隆的纯对象
function toPlain(value) {
  return JSON.parse(JSON.stringify(value));
}

const idbBackend = {
  name: 'idb',
  async getAll(storeName, indexName = null, range = null) {
    const store = await idbTx(storeName);
    const source = indexName ? store.index(indexName) : store;
    return reqToPromise(source.getAll(range));
  },
  async get(storeName, key) {
    const store = await idbTx(storeName);
    return reqToPromise(store.get(key));
  },
  async add(storeName, value) {
    const store = await idbTx(storeName, 'readwrite');
    return reqToPromise(store.add(toPlain(value)));
  },
  async put(storeName, value) {
    const store = await idbTx(storeName, 'readwrite');
    return reqToPromise(store.put(toPlain(value)));
  },
  async delete(storeName, key) {
    const store = await idbTx(storeName, 'readwrite');
    return reqToPromise(store.delete(key));
  },
  async clear(storeName) {
    const store = await idbTx(storeName, 'readwrite');
    return reqToPromise(store.clear());
  },
  async getByIndex(storeName, indexName, value) {
    const store = await idbTx(storeName);
    return reqToPromise(store.index(indexName).getAll(value));
  },
};

// ============ localStorage 后端（file:// 降级） ============
// 内存缓存：避免每次读写都整体 JSON 解析/序列化。
// 板件量大时（数百块以上）逐条全量解析曾导致"完成打捆"卡顿十几秒，加缓存后读写均为内存操作。
const lsCache = {};
let _lsQuotaWarned = false;
function lsRead(storeName) {
  if (lsCache[storeName]) return lsCache[storeName];
  let arr = [];
  try { arr = JSON.parse(localStorage.getItem(LS_PREFIX + storeName) || '[]') || []; }
  catch (e) { arr = []; }
  lsCache[storeName] = arr;
  return arr;
}
function lsWrite(storeName, arr) {
  lsCache[storeName] = arr;
  try {
    localStorage.setItem(LS_PREFIX + storeName, JSON.stringify(arr));
  } catch (e) {
    // 存储空间不足：本次数据仅保留在内存中，保证界面不卡死不崩溃，提示用户导出备份
    if (!_lsQuotaWarned) {
      _lsQuotaWarned = true;
      console.warn('本地存储空间已满，数据暂时只保存在内存中，请尽快导出备份并清理不需要的订单', e);
    }
  }
}
function keyPathOf(storeName) {
  return KEY_PATHS[storeName] || 'id';
}

const lsBackend = {
  name: 'ls',
  async getAll(storeName) {
    return lsRead(storeName);
  },
  async get(storeName, key) {
    const kp = keyPathOf(storeName);
    return lsRead(storeName).find(it => it[kp] === key) || null;
  },
  async add(storeName, value) {
    const arr = lsRead(storeName);
    const v = JSON.parse(JSON.stringify(value));
    if (keyPathOf(storeName) === 'id' && (v.id === null || v.id === undefined)) {
      v.id = arr.reduce((m, it) => Math.max(m, Number(it.id) || 0), 0) + 1;
    }
    arr.push(v);
    lsWrite(storeName, arr);
    return v[keyPathOf(storeName)];
  },
  async put(storeName, value) {
    const arr = lsRead(storeName);
    const v = JSON.parse(JSON.stringify(value));
    const kp = keyPathOf(storeName);
    if (kp === 'id' && (v.id === null || v.id === undefined)) {
      v.id = arr.reduce((m, it) => Math.max(m, Number(it.id) || 0), 0) + 1;
    }
    const idx = arr.findIndex(it => it[kp] === v[kp]);
    if (idx >= 0) arr[idx] = v; else arr.push(v);
    lsWrite(storeName, arr);
    return v[kp];
  },
  async delete(storeName, key) {
    const kp = keyPathOf(storeName);
    lsWrite(storeName, lsRead(storeName).filter(it => it[kp] !== key));
  },
  async clear(storeName) {
    lsWrite(storeName, []);
  },
  async getByIndex(storeName, indexName, value) {
    return lsRead(storeName).filter(it => it[indexName] === value);
  },
};

// ============ 探测可用后端 ============
function probeBackend() {
  return new Promise((resolve) => {
    // 允许强制指定，便于排障：控制台设 window.__DABAO_FORCE_LS__ = true，或 URL 加 ?forceLS=1 后刷新
    const forceLS = window.__DABAO_FORCE_LS__ === true || /[?&]forceLS=1/.test(window.location.search || '');
    if (forceLS || !window.indexedDB) {
      return resolve(lsBackend);
    }
    let req;
    try {
      req = indexedDB.open('__dabao_idb_probe__');
    } catch {
      return resolve(lsBackend);
    }
    const timer = setTimeout(() => {
      try { req.result && req.result.close(); } catch {}
      resolve(lsBackend);
    }, 1500);
    req.onupgradeneeded = (e) => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains('probe')) d.createObjectStore('probe', { keyPath: 'id' });
    };
    req.onerror = () => { clearTimeout(timer); resolve(lsBackend); };
    req.onsuccess = () => {
      clearTimeout(timer);
      const d = req.result;
      try {
        const tx = d.transaction('probe', 'readwrite');
        tx.objectStore('probe').put({ id: 1, v: 'x' });
        const getReq = tx.objectStore('probe').get(1);
        getReq.onsuccess = () => {
          const ok = !!(getReq.result && getReq.result.v === 'x');
          d.close();
          try { indexedDB.deleteDatabase('__dabao_idb_probe__'); } catch {}
          resolve(ok ? idbBackend : lsBackend);
        };
        tx.onerror = () => { d.close(); resolve(lsBackend); };
      } catch {
        d.close();
        resolve(lsBackend);
      }
    };
  });
}

let _backendPromise = null;
function getBackend() {
  if (!_backendPromise) _backendPromise = probeBackend();
  return _backendPromise;
}

// ============ 对外统一接口 ============
const DB = {
  backend: null, // init 后填充为 'idb' / 'ls'
  async getAll(storeName, indexName = null, range = null) {
    return (await getBackend()).getAll(storeName, indexName, range);
  },
  async get(storeName, key) {
    return (await getBackend()).get(storeName, key);
  },
  async add(storeName, value) {
    return (await getBackend()).add(storeName, value);
  },
  async put(storeName, value) {
    return (await getBackend()).put(storeName, value);
  },
  async delete(storeName, key) {
    return (await getBackend()).delete(storeName, key);
  },
  async clear(storeName) {
    return (await getBackend()).clear(storeName);
  },
  async getByIndex(storeName, indexName, value) {
    return (await getBackend()).getByIndex(storeName, indexName, value);
  },

  // 导出全部数据（备份用）
  async exportAll() {
    const data = {};
    for (const name of STORES) {
      data[name] = await this.getAll(name);
    }
    return { version: DB_VERSION, exportedAt: new Date().toISOString(), data };
  },

  // 导入全部数据（恢复用）—— 通用实现，两种后端均可用
  async importAll(backup) {
    for (const name of STORES) {
      await this.clear(name);
      const items = (backup.data && backup.data[name]) || [];
      for (const it of items) {
        await this.put(name, it);
      }
    }
  },
};

// 应用启动时调用：确定后端
async function initDB() {
  DB.backend = (await getBackend()).name;
  return DB.backend;
}

// 初始化默认设置
async function initDefaults() {
  const defaults = [
    { key: 'cardboard_length', value: '2500', description: '大纸皮长度(mm)' },
    { key: 'cardboard_width', value: '1200', description: '大纸皮宽度(mm)' },
    { key: 'max_layers', value: '3', description: '每捆最大层数' },
  ];
  for (const d of defaults) {
    const existing = await DB.get('settings', d.key);
    if (!existing) await DB.put('settings', d);
  }
  const tpls = await DB.getAll('templates');
  if (tpls.length === 0) {
    await DB.add('templates', { name: '默认模板', is_default: 1, config: DEFAULT_TEMPLATE_CONFIG() });
  } else {
    // 老版本模板自动补齐新增字段（区域、D1~D20），不覆盖用户已配置的列名
    const def = DEFAULT_TEMPLATE_CONFIG();
    for (const t of tpls) {
      let changed = false;
      if (!t.config) { t.config = def; changed = true; }
      else {
        t.config.columns = t.config.columns || {};
        for (const field of Object.keys(def.columns)) {
          if (!t.config.columns[field]) { t.config.columns[field] = def.columns[field]; changed = true; }
        }
      }
      if (changed) await DB.put('templates', t);
    }
  }
}

function DEFAULT_TEMPLATE_CONFIG() {
  const columns = {
    panel_no: { label: '板件编号', required: false },
    panel_name: { label: '板件名称', required: false },
    area: { label: '区域', required: false },
    length: { label: '长', required: true, type: 'number' },
    width: { label: '宽', required: true, type: 'number' },
    thickness: { label: '厚', required: true, type: 'number' },
    material: { label: '材质', required: false },
    color: { label: '颜色', required: false },
    quantity: { label: '数量', required: false, type: 'number', default: 1 },
    barcode: { label: '条形码', required: false },
    process_note: { label: '加工备注', required: false },
  };
  // 20 个备用字段 D1~D20（对应开料软件导出的额外列）
  for (let i = 1; i <= 20; i++) {
    columns['d' + i] = { label: 'D' + i, required: false };
  }
  return { sheet_name: 0, header_row: 0, columns };
}
