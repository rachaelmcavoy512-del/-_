/* 认证工具：scrypt 密码哈希 + 会话 token（与 db 解耦，便于测试） */
'use strict';
const crypto = require('crypto');

function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain), salt, 32).toString('hex');
  return salt + ':' + hash;
}
function verifyPassword(plain, stored) {
  if (!stored || stored.indexOf(':') < 0) return false;
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(String(plain), salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(test, 'hex'));
}
function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

/* 角色 → 可见模块（菜单级权限，PRD §4） */
const ROLES = {
  admin:    '管理员',
  designer: '设计拆单',
  workshop: '车间',
  packing:  '库房打包',
  sales:    '业务',
};
/* 模块 key：orders 订单 / nesting 开料排版 / packing 打包 / quote AI工具(原报价) / admin 系统管理 */
const ROLE_MODULES = {
  admin:    ['orders', 'nesting', 'convert', 'remnants', 'packing', 'quote', 'admin'],
  designer: ['orders', 'nesting', 'convert', 'remnants'],
  workshop: ['orders', 'nesting', 'remnants'],   // 车间：看订单+打印标签+余料（按钮级 Phase2 细化）
  packing:  ['packing'],
  sales:    ['orders', 'quote'],
};
function modulesOf(role) { return ROLE_MODULES[role] || []; }
function roleName(role) { return ROLES[role] || role; }

/* ★ 模块目录（唯一源头）：以后新开发模块在这里加一行 + ROLE_MODULES 给角色配默认值，
   左侧菜单、账号管理的模块勾选框自动出现（app.js 从 /api/me 的 catalog 动态渲染，无需改权限代码） */
const MODULE_CATALOG = [
  { key: 'orders',   label: '订单管理', icon: '📋' },
  { key: 'nesting',  label: '开料排版', icon: '🔨' },
  { key: 'convert',  label: '清单转换', icon: '📄' },
  { key: 'remnants', label: '余料库',   icon: '♻️' },
  { key: 'packing',  label: '分拣打包', icon: '📦' },
  { key: 'quote',    label: 'AI 工具',  icon: '🤖' },
];
/* 账号最终可见模块：admin 恒全部；users.modules 设置过用之（无效 key 过滤）；否则按角色默认 */
function userModules(u) {
  const all = MODULE_CATALOG.map(m => m.key);
  if (u.role === 'admin') return all.concat(['admin']);
  const saved = String(u.modules || '').split(',').map(s => s.trim()).filter(k => all.includes(k));
  if (String(u.modules || '').trim()) return saved;
  return (ROLE_MODULES[u.role] || []).filter(k => all.includes(k) || k === 'admin');
}
/* 管理员提交的模块勾选 → 存库逗号串（白名单过滤，admin 角色不存=恒全部） */
function normalizeModules(input, role) {
  if (role === 'admin' || input == null) return '';
  const all = MODULE_CATALOG.map(m => m.key);
  const arr = (Array.isArray(input) ? input : String(input).split(',')).map(s => String(s).trim()).filter(k => all.includes(k));
  return Array.from(new Set(arr)).join(',');
}

module.exports = { hashPassword, verifyPassword, newToken, ROLES, ROLE_MODULES, MODULE_CATALOG, modulesOf, userModules, normalizeModules, roleName };
