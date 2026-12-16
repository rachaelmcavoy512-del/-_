// 打捆与纸皮计算模块（从后端 packing.py 移植）

// 计算包裹六面所需纸皮尺寸
function calcCardboardSize(length, width, height) {
  if (length <= 0 || width <= 0 || height <= 0) return [0, 0];
  return [
    Math.round((length + 2 * height) * 10) / 10,
    Math.round((width + 2 * height) * 10) / 10,
  ];
}

// 自动打捆：按面积降序（大板在下，小板在上），每捆最多 maxLayers 层
function autoBundlePanels(panels, maxLayers = 3) {
  if (!panels || panels.length === 0) return [];
  const sorted = [...panels].sort(
    (a, b) => (b.length || 0) * (b.width || 0) - (a.length || 0) * (a.width || 0)
  );
  const bundles = [];
  let current = [];
  for (const p of sorted) {
    current.push(p);
    if (current.length >= maxLayers) {
      bundles.push(current);
      current = [];
    }
  }
  if (current.length) bundles.push(current);
  return bundles;
}

// 计算一捆尺寸：长=最大长，宽=最大宽，高=板厚之和
function calcBundleDimensions(panels) {
  if (!panels || panels.length === 0) return [0, 0, 0, 0];
  const maxLength = Math.max(...panels.map(p => p.length || 0));
  const maxWidth = Math.max(...panels.map(p => p.width || 0));
  const totalHeight = panels.reduce((sum, p) => sum + (p.thickness || 0) * (p.quantity || 1), 0);
  const totalCount = panels.reduce((sum, p) => sum + (p.quantity || 1), 0);
  const round = v => Math.round(v * 10) / 10;
  return [round(maxLength), round(maxWidth), round(totalHeight), totalCount];
}

// 纸皮利用率（所需面积/大纸皮面积）
function getCardboardUtilization(cbLength, cbWidth, sheetLength = 2500, sheetWidth = 1200) {
  if (sheetLength <= 0 || sheetWidth <= 0) return 0;
  const needed = cbLength * cbWidth;
  const sheet = sheetLength * sheetWidth;
  return sheet === 0 ? 0 : Math.round((needed / sheet) * 10000) / 100;
}
