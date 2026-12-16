// Excel 导入导出模块（使用 SheetJS）

// 解析 Excel 文件为板件数据数组
function parseExcelFile(file, config) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result);
        const wb = XLSX.read(data, { type: 'array' });
        const sheetName = typeof config.sheet_name === 'number'
          ? wb.SheetNames[config.sheet_name]
          : (config.sheet_name || wb.SheetNames[0]);
        const ws = wb.Sheets[sheetName];
        if (!ws) { resolve([]); return; }
        const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
        const columns = config.columns || {};

        const isEmptyVal = (v) => v === '' || v === null || v === undefined || String(v).trim() === '';

        const results = [];
        for (const row of rows) {
          // 整行所有单元格都为空才跳过（不再因为某个映射列为空就丢弃整行）
          const rowHasAnyValue = Object.keys(row).some(k => !isEmptyVal(row[k]));
          if (!rowHasAnyValue) continue;

          const item = {};
          // 以模板字段为准逐个取值，Excel 中缺失的列/空单元格一律按默认值处理
          for (const field of Object.keys(columns)) {
            const colCfg = columns[field] || {};
            const excelCol = colCfg.label;
            let value = row[excelCol];

            if (colCfg.type === 'number') {
              if (isEmptyVal(value)) {
                value = colCfg.default !== undefined ? colCfg.default : null;
              } else {
                const num = parseFloat(value);
                if (isNaN(num)) {
                  value = String(value).trim(); // 保留原文，由校验提示"不是有效数字"
                } else {
                  value = num;
                  if (field === 'quantity' && Number.isInteger(value)) value = parseInt(value);
                }
              }
            } else {
              value = isEmptyVal(value) ? (colCfg.default || '') : String(value).trim();
            }
            item[field] = value;
          }
          results.push(item);
        }
        resolve(results);
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}

// 校验数据：errors 会阻断导入；warnings 仅提示（空单元格已按默认值导入，不阻断）
function validateItems(items, config) {
  const errors = [];
  const warnings = [];
  const columns = config.columns || {};
  const isEmptyVal = (v) => v === '' || v === null || v === undefined;
  items.forEach((item, i) => {
    Object.keys(columns).forEach(field => {
      const cfg = columns[field];
      if (cfg.required && isEmptyVal(item[field])) {
        warnings.push(`第${i + 1}行: ${cfg.label || field} 为空，已按默认值导入，请核对`);
      }
      if (cfg.type === 'number' && !isEmptyVal(item[field])) {
        if (isNaN(parseFloat(item[field]))) {
          errors.push(`第${i + 1}行: ${cfg.label || field} 不是有效数字`);
        }
      }
    });
  });
  return { errors, warnings };
}

// 生成并下载装箱清单 Excel
function exportPackingList(order, bundlesWithItems, panelsMap) {
  // 第一遍：收集有值的备用字段 D1~D20
  const usedDFields = new Set();
  bundlesWithItems.forEach(bundle => {
    bundle.items.forEach(item => {
      const p = panelsMap[item.panel_id];
      if (!p) return;
      for (let i = 1; i <= 20; i++) {
        const f = 'd' + i;
        if (p[f] !== '' && p[f] !== null && p[f] !== undefined) usedDFields.add(f);
      }
    });
  });
  const dSorted = [...usedDFields].sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1)));

  // 第二遍：生成行
  const rows = [];
  bundlesWithItems.forEach(bundle => {
    bundle.items.forEach(item => {
      const p = panelsMap[item.panel_id];
      if (!p) return;
      const row = {
        '订单号': order.order_no || '',
        '订单名称': order.order_name || '',
        '客户': order.customer || '',
        '订单区域': order.area || '',
        '捆号': bundle.bundle_no || '',
        '板件编号': p.panel_no || '',
        '板件名称': p.panel_name || '',
        '板件区域': p.area || '',
        '长(mm)': p.length,
        '宽(mm)': p.width,
        '厚(mm)': p.thickness,
        '数量': item.quantity,
        '材质': p.material || '',
        '颜色': p.color || '',
        '条形码': p.barcode || '',
        '加工备注': p.process_note || '',
        '捆尺寸(长x宽x高)': `${bundle.length}x${bundle.width}x${bundle.height}`,
        '纸皮尺寸(长x宽)': `${bundle.cardboard_length}x${bundle.cardboard_width}`,
      };
      dSorted.forEach(f => { row[f.toUpperCase()] = p[f]; });
      rows.push(row);
    });
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '装箱清单');
  XLSX.writeFile(wb, `${order.order_no || '订单'}_装箱清单.xlsx`);
}

// 下载备份文件
function downloadBackup(backupData) {
  const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const ts = new Date().toISOString().slice(0, 10);
  a.download = `打包软件备份_${ts}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// 读取备份文件
function readBackupFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        resolve(JSON.parse(e.target.result));
      } catch (err) { reject(err); }
    };
    reader.onerror = reject;
    reader.readAsText(file);
  });
}
