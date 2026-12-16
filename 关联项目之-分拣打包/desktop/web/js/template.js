// 应用模板（JS字符串，避免 in-DOM 模板自定义元素自闭合问题，兼容 file://）
window.APP_TEMPLATE = `
<el-container class="app-container">
  <el-aside width="220px" class="sidebar">
    <div class="logo">
      <span class="logo-icon">📦</span>
      <span>墨厘家居打包系统<el-tag v-if="deskMode" size="small" type="success" effect="dark" style="margin-left:6px;transform:scale(.92)">桌面版</el-tag></span>
    </div>
    <el-menu :default-active="activeMenu" @select="navigate" background-color="#304156" text-color="#bfcbd9" active-text-color="#409EFF">
      <el-menu-item index="orders"><span>📋 订单管理</span></el-menu-item>
      <el-menu-item index="scan"><span>📷 扫码打包</span></el-menu-item>
      <el-menu-item index="import"><span>📤 数据导入</span></el-menu-item>
      <el-menu-item index="preprocess"><span>🔧 料单预处理</span></el-menu-item>
      <el-menu-item index="settings"><span>⚙️ 系统设置</span></el-menu-item>
    </el-menu>
  </el-aside>

  <el-container>
    <el-header class="header"><span class="page-title">{{ pageTitle }}</span></el-header>
    <el-main class="main-content">

      <!-- 桌面版：本地服务托管，备份自动写入固定文件，无需任何每日操作 -->
      <div v-if="deskMode" class="auto-bk-bar auto-bk-bar-ok">
        🖥️ 桌面版运行中｜✅ 自动备份位置：{{ deskBackupDir }}（每打完一捆自动保存，可直接拷走换机）<span v-if="lastBackupAt" style="margin-left:10px">｜上次备份：{{ lastBackupAt }}</span>
      </div>
      <!-- 网页版自动备份提醒：开启开关且本次会话还未选择云盘/U盘文件时显示，点一下选好位置后全天自动写入 -->
      <div v-else-if="autoBackupEnabled && fsAccessSupported && !autoBackupTargetName" class="auto-bk-bar" @click="pickAutoBackupFile">
        📁 点此开启「云盘 / U盘自动备份」：在弹出的窗口中选择 WPS 云盘或 U 盘里的备份文件，之后每打完一捆自动保存，不用再手动导出（每次打开软件点这一次即可）
      </div>
      <div v-else-if="autoBackupEnabled && autoBackupTargetName" class="auto-bk-bar auto-bk-bar-ok">
        ✅ 自动备份已开启：数据变动会自动写入「{{ autoBackupTargetName }}」，本机下载文件夹也会留存日期快照
      </div>

      <!-- 订单管理 -->
      <div v-if="view === 'orders'">
        <el-card>
          <div class="toolbar">
            <el-input v-model="orderFilter.keyword" placeholder="搜索订单号/名称/客户" style="width: 300px" clearable @clear="loadOrders"></el-input>
            <el-select v-model="orderFilter.status" placeholder="状态" clearable style="width: 120px" @change="loadOrders">
              <el-option label="待打包" value="待打包"></el-option>
              <el-option label="正在打包" value="正在打包"></el-option>
              <el-option label="板件打包完成" value="板件打包完成"></el-option>
            </el-select>
            <el-select v-model="orderFilter.type" placeholder="类型" clearable style="width: 110px" @change="loadOrders">
              <el-option label="油漆" value="油漆"></el-option>
              <el-option label="免漆" value="免漆"></el-option>
              <el-option label="混合" value="混合"></el-option>
            </el-select>
            <el-button type="primary" @click="openOrderDialog()">➕ 新建订单</el-button>
            <el-button @click="openRecycle">🗑 回收站</el-button>
          </div>
          <div style="margin-top: 16px">
            <el-table :data="orderPageRows" border stripe :row-class-name="() => 'order-row-hover'" empty-text="暂无数据">
              <el-table-column type="index" label="序号" width="55" align="center">
                <template #default="{ $index }">{{ (orderPage.currentPage - 1) * orderPage.pageSize + $index + 1 }}</template>
              </el-table-column>
              <el-table-column label="订单号 / 订单名称" width="220">
                <template #default="{ row }">
                  <div style="font-weight:700;font-size:13px;color:#303133">{{ row.order_no }}</div>
                  <div style="color:#606266;font-size:12px;margin-top:1px" :title="row.order_name">{{ row.order_name }}</div>
                  <div v-if="row.remark" style="color:#909399;font-size:11px;margin-top:1px" :title="row.remark">📝 {{ row.remark }}</div>
                </template>
              </el-table-column>
              <el-table-column prop="customer" label="客户" width="110" show-overflow-tooltip></el-table-column>
              <el-table-column prop="designer" label="设计师" width="70" align="center"></el-table-column>
              <el-table-column label="类型" width="72" align="center">
                <template #default="{ row }">
                  <el-tag v-if="row._type" size="small" effect="light" :type="row._type === '油漆' ? 'warning' : (row._type === '免漆' ? 'success' : 'info')">{{ row._type }}</el-tag>
                  <span v-else style="color:#c0c4cc;font-size:12px">-</span>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="100" align="center">
                <template #default="{ row }">
                  <el-tag v-if="row.status === '板件打包完成'" size="small" type="success" effect="dark">✅ 已完成</el-tag>
                  <el-tag v-else-if="row.status === '正在打包'" size="small" type="warning" effect="dark">🟡 打包中</el-tag>
                  <el-tag v-else size="small" type="info" effect="dark">{{ row.locked === 1 ? '🔒' : '📦' }} {{ row.status === '待打包' ? '待打包' : row.status }}</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="五金" width="110" align="center">
                <template #default="{ row }">
                  <el-tag v-if="row.hardware_status === '五金打包完成'" type="success" size="small">✅ 完成</el-tag>
                  <el-button v-else size="small" type="warning" plain style="padding:2px 8px;font-size:12px" @click="toggleHardwareDone(row)">点此完成</el-button>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="330">
                <template #default="{ row }">
                  <div style="display:flex;gap:4px;flex-wrap:nowrap">
                    <el-button size="small" style="padding:4px 10px" @click="openPanels(row)">📋 板件</el-button>
                    <el-button size="small" type="warning" style="padding:4px 10px" @click="openScan(row)">📷 扫码</el-button>
                    <el-button size="small" type="primary" style="padding:4px 10px" @click="openPacking(row)">📦 打捆</el-button>
                    <el-button size="small" type="success" style="padding:4px 10px" @click="openLabels(row)">🏷️ 标签</el-button>
                    <el-button size="small" :type="row.locked === 1 ? 'warning' : 'info'" style="padding:4px 8px" @click="row.locked === 1 ? unlockOrder(row) : openOrderDialog(row)">
                      {{ row.locked === 1 ? '🔓' : '✏️' }}
                    </el-button>
                    <el-dropdown trigger="click" @command="(arr) => handleOrderDropdownCommand(arr)" style="display:inline-block">
                      <el-button size="small" style="padding:4px 8px">⋯</el-button>
                      <template #dropdown>
                        <el-dropdown-menu>
                          <el-dropdown-item v-if="!row.locked && row.status === '板件打包完成'" :command="['relock', row]" style="color:#e6a23c">🔒 锁定订单</el-dropdown-item>
                          <el-dropdown-item :command="['more', row]" style="color:#409eff">🔗 完整订单对比（高级）</el-dropdown-item>
                          <el-dropdown-item :command="['delete', row]" style="color:#f56c6c">🗑️ 删除此订单</el-dropdown-item>
                        </el-dropdown-menu>
                      </template>
                    </el-dropdown>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="打包备注" width="140" show-overflow-tooltip>
                <template #default="{ row }">
                  <span v-if="row.packing_remark" :title="row.packing_remark">{{ row.packing_remark }}</span>
                  <span v-else style="color:#c0c4cc;font-size:12px">-</span>
                </template>
              </el-table-column>
              <el-table-column prop="created_at" label="创建时间" width="150">
                <template #default="{ row }">{{ formatDate(row.created_at) }}</template>
              </el-table-column>
            </el-table>
            <!-- 分页器 -->
            <div style="margin-top:12px;display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap">
              <span style="color:#909399;font-size:13px">共 {{ filteredOrders.length }} 条</span>
              <el-button size="small" :disabled="orderPage.currentPage <= 1" @click="orderPage.currentPage--">◀ 上一页</el-button>
              <span style="color:#606266;font-size:13px">第 {{ orderPage.currentPage }} / {{ orderPageTotalPages }} 页</span>
              <el-button size="small" :disabled="orderPage.currentPage >= orderPageTotalPages" @click="orderPage.currentPage++">下一页 ▶</el-button>
              <el-select size="small" style="width:120px" :model-value="orderPage.pageSize" @change="(v) => { orderPage.pageSize = v; orderPage.currentPage = 1; localStorage.setItem('db.orderPageSize', v); }">
                <el-option :value="10" label="10 条/页"></el-option>
                <el-option :value="20" label="20 条/页"></el-option>
                <el-option :value="50" label="50 条/页"></el-option>
                <el-option :value="100" label="100 条/页"></el-option>
              </el-select>
            </div>
          </div>
        </el-card>
      </div>

      <!-- 板件管理 -->
      <div v-if="view === 'panels'">
        <el-card>
          <div class="toolbar">
            <el-button @click="goOrders">← 返回</el-button>
            <span class="order-info">{{ currentOrder.order_no }} - {{ currentOrder.order_name }}</span>
            <el-select v-model="panelFilterField" size="small" style="width: 100px">
              <el-option label="全部字段" value="all"></el-option>
              <el-option label="区域" value="area"></el-option>
              <el-option label="编号" value="panel_no"></el-option>
              <el-option label="名称" value="panel_name"></el-option>
              <el-option label="材质" value="material"></el-option>
              <el-option label="颜色" value="color"></el-option>
              <el-option label="条码" value="barcode"></el-option>
              <el-option label="D1" value="d1"></el-option>
              <el-option label="D2" value="d2"></el-option>
              <el-option label="D3" value="d3"></el-option>
              <el-option label="D4" value="d4"></el-option>
            </el-select>
            <el-input v-model="panelFilter" size="small" placeholder="输入关键字" style="width: 180px" clearable></el-input>
            <el-select v-model="panelStatusFilter" placeholder="状态" clearable size="small" style="width: 100px">
              <el-option label="待打包" value="待打包"></el-option>
              <el-option label="已打包" value="已打包"></el-option>
            </el-select>
            <el-button type="primary" @click="openPanelDialog()">➕ 添加板件</el-button>
            <el-button type="success" @click="printAllPanelLabels(panels)">🏷️ 打印全部板件标签</el-button>
            <el-button type="warning" @click="doExportPanels">📊 导出板件清单</el-button>
          </div>
          <el-table :data="panelsShown" border stripe style="margin-top: 16px" empty-text="暂无数据">
            <el-table-column type="index" label="序号" width="60"></el-table-column>
            <el-table-column label="状态" width="80">
              <template #default="{ row }">
                <el-tag size="small" :type="row.status === '已打包' ? 'success' : 'info'">{{ row.status }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="panel_no" label="板件编号" width="120"></el-table-column>
            <el-table-column prop="panel_name" label="板件名称" width="140"></el-table-column>
            <el-table-column prop="area" label="区域" width="90"></el-table-column>
            <el-table-column prop="length" label="长(mm)" width="90"></el-table-column>
            <el-table-column prop="width" label="宽(mm)" width="90"></el-table-column>
            <el-table-column prop="thickness" label="厚(mm)" width="80"></el-table-column>
            <el-table-column prop="material" label="材质" width="100"></el-table-column>
            <el-table-column prop="color" label="颜色" width="100"></el-table-column>
            <el-table-column prop="quantity" label="数量" width="70"></el-table-column>
            <el-table-column prop="barcode" label="条形码" width="130"></el-table-column>
            <el-table-column prop="process_note" label="加工备注"></el-table-column>
            <el-table-column label="操作" width="190" fixed="right">
              <template #default="{ row }">
                <el-button size="small" link type="success" @click="printPanelLabel(row)">标签</el-button>
                <el-button size="small" link :disabled="currentOrder.locked === 1" @click="openPanelDialog(row)">编辑</el-button>
                <el-button size="small" link type="danger" :disabled="currentOrder.locked === 1" @click="removePanel(row)">删除</el-button>
              </template>
            </el-table-column>
          </el-table>
          <div v-if="panels.length > panelsShown.length" style="color:#909399;font-size:12px;padding-top:6px">
            板件较多，仅显示前 {{ panelsShown.length }} 块；导出装箱清单包含全部板件
          </div>
        </el-card>
      </div>

      <!-- 打捆包装 -->
      <div v-if="view === 'packing'">
        <el-card>
          <div class="toolbar">
            <el-button @click="goOrders">← 返回</el-button>
            <span class="order-info">{{ currentOrder.order_no }} - {{ currentOrder.order_name }}</span>
            <el-input-number v-model="packingMaxLayers" :min="1" :max="10" size="small"></el-input-number>
            <span style="margin-left: 4px">层/捆</span>
            <el-button type="primary" @click="doAutoBundle" :disabled="currentOrder.locked === 1">✨ 自动打捆</el-button>
            <el-button type="success" @click="openManualBundle" :disabled="currentOrder.locked === 1">➕ 手动打捆</el-button>
            <el-tag v-if="currentOrder.locked === 1" type="info" style="margin-left:8px">🔒 订单已锁定</el-tag>
            <el-button v-if="currentOrder.locked === 1" size="small" type="warning" style="margin-left:6px" @click="unlockOrder(currentOrder)">🔓 解锁</el-button>
          </div>
        </el-card>
        <el-row :gutter="16" style="margin-top: 16px">
          <el-col :span="12">
            <el-card>
              <template #header><b>待打包板件 ({{ pendingPanels.length }})</b></template>
              <el-table :data="pendingShown" border stripe height="520" empty-text="暂无待打包板件" @selection-change="v => selectedPanels = v">
                <el-table-column type="selection" width="45"></el-table-column>
                <el-table-column prop="area" label="区域" width="80"></el-table-column>
                <el-table-column prop="panel_no" label="编号" width="100"></el-table-column>
                <el-table-column prop="panel_name" label="名称" width="120"></el-table-column>
                <el-table-column label="尺寸" width="160">
                  <template #default="{ row }">{{ row.length }}×{{ row.width }}×{{ row.thickness }}</template>
                </el-table-column>
                <el-table-column prop="quantity" label="数量" width="60"></el-table-column>
                <el-table-column prop="material" label="材质"></el-table-column>
              </el-table>
            </el-card>
          </el-col>
          <el-col :span="12">
            <el-card>
              <template #header><b>已打包捆包 ({{ bundles.length }})</b></template>
              <div v-for="b in packingRecentBundles" :key="b.id" class="bundle-item">
                <div class="bundle-header">
                  <el-tag type="success">{{ b.bundle_no }}</el-tag>
                  <span>{{ b.panel_count }} 块</span>
                  <span>尺寸: {{ b.length }}×{{ b.width }}×{{ b.height }}mm</span>
                  <span>纸皮: {{ b.cardboard_length }}×{{ b.cardboard_width }}mm</span>
                  <el-button size="small" type="danger" link :disabled="currentOrder.locked === 1" @click="removeBundle(b)">删除</el-button>
                </div>
                <el-table :data="bundleItemsMap[b.id] || []" border size="small" style="margin-top: 8px" empty-text=" ">
                  <el-table-column label="编号" width="100">
                    <template #default="{ row }">{{ panelMap[row.panel_id] ? panelMap[row.panel_id].panel_no : '' }}</template>
                  </el-table-column>
                  <el-table-column label="名称" width="110">
                    <template #default="{ row }">{{ panelMap[row.panel_id] ? panelMap[row.panel_id].panel_name : '' }}</template>
                  </el-table-column>
                  <el-table-column label="尺寸" width="150">
                    <template #default="{ row }">
                      <template v-if="panelMap[row.panel_id]">{{ panelMap[row.panel_id].length }}×{{ panelMap[row.panel_id].width }}×{{ panelMap[row.panel_id].thickness }}</template>
                    </template>
                  </el-table-column>
                  <el-table-column prop="quantity" label="数量" width="60"></el-table-column>
                </el-table>
              </div>
              <div v-if="bundles.length > packingRecentBundles.length" style="color:#909399;font-size:12px;padding:6px 0">
                捆包较多，仅显示最近 {{ packingRecentBundles.length }} 捆；全部捆包请到"标签报表"页查看
              </div>
              <el-empty v-if="bundles.length === 0" description="暂无捆包"></el-empty>
            </el-card>
          </el-col>
        </el-row>
      </div>

      <!-- 扫码打包 -->
      <div v-if="view === 'scan'">
        <el-card>
          <div class="toolbar">
            <el-select v-model="scanOrderId" filterable placeholder="选择订单（也可直接扫订单二维码）" style="width: 460px;font-size:15px" @change="onScanOrderChange">
              <el-option v-for="o in orders" :key="o.id" :label="(o.order_no || '') + ' - ' + (o.order_name || '')" :value="o.id">
                <span>{{ o.order_no }} - {{ o.order_name }}</span>
                <el-tag size="small" :type="(o.type === '油漆' || o.type === '混油') ? 'danger' : (o.type === '免漆' || o.type === '木皮') ? 'success' : 'info'" style="margin-left:6px">{{ o.type || '未分类' }}</el-tag>
                <el-tag size="small" :type="o.status === '板件打包完成' ? 'success' : (o.status === '正在打包' ? 'warning' : 'info')" style="float:right">{{ o.status }}</el-tag>
              </el-option>
            </el-select>
            <el-input v-model="scanPacker" placeholder="打包人" style="width: 140px"></el-input>
            <span title="扫码后自动语音播报，播报内容在系统设置-语音播报中自定义" style="display:flex;align-items:center;gap:6px;color:#606266;font-size:13px">
              🔊 语音播报
              <el-switch v-model="voiceEnabled" @change="saveVoiceSettings"></el-switch>
            </span>
            <span v-if="scanOrder" style="color:#909399;font-size:13px">当前订单区域：{{ scanOrder.area || '—' }}</span>
          </div>
        </el-card>

        <el-card class="scan-card" :class="'scan-flash-' + scanFlash" style="margin-top: 16px">
          <div style="display:flex;gap:12px;align-items:center">
            <span style="font-size:22px">📷</span>
            <el-input
              ref="scanInput"
              v-model="scanCode"
              size="large"
              placeholder="光标停在这里，扫码枪扫描后自动识别（也可手输后按回车）"
              @keyup.enter="onScanEnter"
              clearable
            ></el-input>
            <el-button type="primary" size="large" @click="onScanEnter">识别</el-button>
          </div>
          <div style="margin-top:8px;color:#909399;font-size:12px">
            作业流程：板件按区域分拣 → 扫码枪逐件扫描（自动识别加入本捆） → 扫够一捆点"完成打捆" → 打印箱唛标签贴在纸皮外。扫错可在右侧"本捆已扫"中点移除。
          </div>
        </el-card>

        <el-row :gutter="16" style="margin-top: 16px">
          <el-col :span="15">
            <el-card>
              <template #header>
                <div style="display:flex;align-items:center;gap:12px">
                  <b>待扫板件 ({{ scanPendingPanels.length }})</b>
                  <div style="flex:1"></div>
                  <el-button size="small" type="success" @click="bulkScanFiltered" :disabled="scanPendingPanels.length === 0 || (currentOrder && currentOrder.locked === 1)">⚡ 一键扫码（{{ scanPendingPanels.length }}）</el-button>
                  <el-button size="small" @click="printAllPanelLabels(scanPendingPanels)">🏷️ 打印全部板件标签</el-button>
                </div>
              </template>
              <!-- 高级筛选条件构建器 -->
              <div v-if="scanConditions.length > 0" style="margin-bottom: 12px;padding: 8px 10px;background:#f5f7fa;border-radius:6px;border:1px solid #ebeef5">
                <div v-for="(c, i) in scanConditions" :key="i" style="display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap">
                  <span style="font-size:12px;color:#909399;width:32px">#{{ i + 1 }}</span>
                  <el-select size="small" v-model="c.field" style="width:110px">
                    <el-option v-for="f in SCAN_FILTER_FIELDS" :key="f.key" :label="f.label" :value="f.key"></el-option>
                  </el-select>
                  <el-select size="small" v-model="c.op" style="width:72px">
                    <el-option v-for="op in scanOpsFor(c.field)" :key="op.key" :label="op.label" :value="op.key"></el-option>
                  </el-select>
                  <el-input v-if="c.op !== 'is_empty' && c.op !== 'not_empty'" size="small" v-model="c.val" :placeholder="scanFieldMeta(c.field).type === 'num' ? '数字' : '输入值'" style="width:110px" clearable></el-input>
                  <template v-if="c.op === 'between'">
                    <span style="color:#909399;font-size:12px">~</span>
                    <el-input size="small" v-model="c.val2" placeholder="数字" style="width:90px" clearable></el-input>
                  </template>
                  <el-button size="small" link type="danger" @click="removeScanCond(i)">✕</el-button>
                </div>
                <div style="display:flex;gap:6px;align-items:center">
                  <el-button size="small" @click="addScanCond">➕ 添加条件</el-button>
                  <el-button size="small" link @click="resetScanConds">🔄 重置</el-button>
                  <span style="margin-left:auto;color:#909399;font-size:12px">多条件之间：
                    <el-radio-group v-model="scanLogic" size="small" style="vertical-align:middle">
                      <el-radio-button value="AND">全部满足</el-radio-button>
                      <el-radio-button value="OR">任一满足</el-radio-button>
                    </el-radio-group>
                  </span>
                </div>
              </div>
              <el-table :data="scanPendingShown" border stripe height="460" empty-text="请先选择订单"
                :row-class-name="r => scanEntryCount(r.row.id) > 0 ? 'scan-row-inbundle' : ''">
                <el-table-column prop="area" label="区域" width="80"></el-table-column>
                <el-table-column prop="panel_no" label="编号" width="100"></el-table-column>
                <el-table-column prop="panel_name" label="名称" width="120"></el-table-column>
                <el-table-column prop="length" label="高" width="70"></el-table-column>
                <el-table-column prop="width" label="宽" width="70"></el-table-column>
                <el-table-column prop="thickness" label="厚" width="55"></el-table-column>
                <el-table-column prop="quantity" label="数量" width="55"></el-table-column>
                <el-table-column prop="color" label="颜色" width="90" show-overflow-tooltip></el-table-column>
                <el-table-column label="本捆" width="70">
                  <template #default="{ row }">
                    <el-tag v-if="scanEntryCount(row.id) > 0" size="small" type="success">{{ scanEntryCount(row.id) }}件</el-tag>
                  </template>
                </el-table-column>
                <el-table-column prop="barcode" label="条码" min-width="110" show-overflow-tooltip></el-table-column>
                <el-table-column prop="d1" label="D1" min-width="60" show-overflow-tooltip>
                  <template #default="{ row }">{{ row.d1 || '' }}</template>
                </el-table-column>
                <el-table-column prop="d2" label="D2" min-width="60" show-overflow-tooltip>
                  <template #default="{ row }">{{ row.d2 || '' }}</template>
                </el-table-column>
                <el-table-column prop="d3" label="D3" min-width="70" show-overflow-tooltip>
                  <template #default="{ row }">{{ row.d3 || '' }}</template>
                </el-table-column>
                <el-table-column prop="d4" label="D4" min-width="70" show-overflow-tooltip>
                  <template #default="{ row }">{{ row.d4 || '' }}</template>
                </el-table-column>
                <el-table-column label="扫码" width="62" fixed="right">
                  <template #default="{ row }">
                    <el-button size="small" type="primary" link @click="clickScanPanel(row)">扫码</el-button>
                  </template>
                </el-table-column>
                <el-table-column label="板件标签" width="80" fixed="right">
                  <template #default="{ row }">
                    <el-button size="small" type="success" link @click="printPanelLabel(row)">打印板件标签</el-button>
                  </template>
                </el-table-column>
              </el-table>
              <div v-if="scanPendingPanels.length > scanPendingShown.length" style="color:#909399;font-size:12px;padding-top:6px">
                仅显示前 {{ scanPendingShown.length }} 条待扫板件，更多请用上方筛选按区域/编号/名称/高宽厚/条码查找
              </div>
            </el-card>
          </el-col>
          <el-col :span="9">
            <el-card>
              <template #header>
                <div style="display:flex;align-items:center;justify-content:space-between">
                  <b>本捆已扫 ({{ scanTotalCount }} 块)</b>
                  <div>
                    <el-button size="small" @click="clearScanEntries" :disabled="scanEntries.length === 0">🗑️ 清空</el-button>
                    <el-button type="primary" @click="finishScanBundle" :disabled="scanEntries.length === 0 || (currentOrder && currentOrder.locked === 1)" style="font-size:15px;font-weight:700;padding:10px 22px;border:2px solid #e6a23c;box-shadow:0 2px 8px rgba(230,162,60,.3)">✅ 完成打捆（{{ scanTotalCount }}块）</el-button>
                  </div>
                </div>
              </template>
              <el-table :data="scanEntryPanels" border size="small" max-height="220" empty-text="尚未扫描，扫描后板件会出现在这里">
                <el-table-column prop="area" label="区域" width="70"></el-table-column>
                <el-table-column prop="panel_no" label="编号" width="95"></el-table-column>
                <el-table-column prop="panel_name" label="名称" width="110"></el-table-column>
                <el-table-column label="尺寸" width="135">
                  <template #default="{ row }">{{ row.length }}×{{ row.width }}×{{ row.thickness }}</template>
                </el-table-column>
                <el-table-column label="已扫/数量" width="85">
                  <template #default="{ row }">{{ row.scan_count }}/{{ row.quantity }}</template>
                </el-table-column>
                <el-table-column label="操作" width="60">
                  <template #default="{ row }">
                    <el-button size="small" link type="danger" @click="removeScanEntry(row.id)">移除</el-button>
                  </template>
                </el-table-column>
              </el-table>
            </el-card>

            <el-card style="margin-top: 16px">
              <template #header>
                <b>本订单已打捆 ({{ bundles.length }})</b>
                <span style="color:#909399;font-size:12px;margin-left:8px">最新 {{ scanRecentBundles.length }} 捆在上</span>
              </template>
              <div v-for="b in scanRecentBundles" :key="b.id" class="bundle-item">
                <div class="bundle-header">
                  <el-tag type="success" effect="dark" style="font-size:16px;font-weight:900;padding:4px 14px">{{ b.bundle_no }}</el-tag>
                  <span><b style="font-size:14px">{{ b.panel_count }}</b> 块</span>
                  <span>{{ b.length }}×{{ b.width }}×{{ b.height }}mm</span>
                  <span>纸皮 {{ b.cardboard_length }}×{{ b.cardboard_width }}mm</span>
                  <span v-if="b.packed_at" style="margin-left:auto;color:#909399;font-size:12px">🕒 {{ formatDate(b.packed_at) }}</span>
                </div>
                <div style="margin-top:8px;display:flex;gap:6px">
                  <el-button size="small" type="primary" @click="printLabel(b)">🖨️ 打印标签</el-button>
                  <el-button size="small" type="warning" :disabled="currentOrder && currentOrder.locked === 1" @click="openEditBundle(b)">✏️ 编辑</el-button>
                  <el-button size="small" @click="viewLabel(b)">📋 详情</el-button>
                  <el-button size="small" type="danger" plain :disabled="currentOrder && currentOrder.locked === 1" @click="removeBundle(b)" style="margin-left:auto;font-weight:700">↩️ 撤销此捆</el-button>
                </div>
              </div>
              <div v-if="bundles.length > scanRecentBundles.length" style="color:#909399;font-size:12px;padding-top:6px">
                仅显示最近 {{ scanRecentBundles.length }} 捆，全部捆包请到"标签报表"页查看和打印
              </div>
              <el-empty v-if="bundles.length === 0" description="暂无捆包" :image-size="60"></el-empty>
            </el-card>
          </el-col>
        </el-row>
      </div>

      <!-- 标签报表 -->
      <div v-if="view === 'labels'">
        <el-card>
          <div class="toolbar">
            <el-button @click="goOrders">← 返回</el-button>
            <span class="order-info">{{ currentOrder.order_no }} - {{ currentOrder.order_name }}</span>
            <el-input v-model="labelFilter" placeholder="按捆号/打包人筛选" style="width: 200px" clearable size="small"></el-input>
            <el-button type="primary" @click="doExportPackingList">📥 导出装箱清单</el-button>
            <el-button type="warning" @click="printAllLabels" :disabled="bundles.length === 0">🖨️ 打印全部标签</el-button>
          </div>
        </el-card>

        <el-card v-if="orderSummary" style="margin-top: 16px">
          <template #header><b>订单汇总</b></template>
          <el-descriptions :column="3" border>
            <el-descriptions-item label="订单号">{{ orderSummary.order_no }}</el-descriptions-item>
            <el-descriptions-item label="订单名称">{{ orderSummary.order_name }}</el-descriptions-item>
            <el-descriptions-item label="客户">{{ orderSummary.customer }}</el-descriptions-item>
            <el-descriptions-item label="设计师">{{ orderSummary.designer }}</el-descriptions-item>
            <el-descriptions-item label="区域">{{ orderSummary.area }}</el-descriptions-item>
            <el-descriptions-item label="打包人">{{ orderSummary.packers }}</el-descriptions-item>
            <el-descriptions-item label="捆包数">{{ orderSummary.bundle_count }}</el-descriptions-item>
            <el-descriptions-item label="总板数">{{ orderSummary.total_panels }}</el-descriptions-item>
            <el-descriptions-item label="纸皮总面积(m²)">{{ orderSummary.total_cardboard_area }}</el-descriptions-item>
            <el-descriptions-item label="打包进度" :span="3">
              <el-progress :percentage="orderSummary.pack_progress" :status="orderSummary.pack_progress === 100 ? 'success' : ''"></el-progress>
              <span style="margin-left:8px;font-size:12px;color:#909399">已打包 {{ orderSummary.packed_panels }} / 共 {{ orderSummary.all_panels }} 块</span>
            </el-descriptions-item>
          </el-descriptions>
        </el-card>

        <el-row :gutter="16" style="margin-top: 16px">
          <el-col :span="8" v-for="b in labelsShownBundles" :key="b.id">
            <el-card class="label-card">
              <div class="label-title">{{ b.bundle_no }}</div>
              <div class="label-row"><span>订单:</span> {{ currentOrder.order_name }}</div>
              <div class="label-row"><span>区域:</span> {{ currentOrder.area }}</div>
              <div class="label-row"><span>板件数:</span> {{ b.panel_count }}</div>
              <div class="label-row"><span>尺寸:</span> {{ b.length }}×{{ b.width }}×{{ b.height }}</div>
              <div class="label-row"><span>纸皮:</span> {{ b.cardboard_length }}×{{ b.cardboard_width }}</div>
              <div class="label-row" v-if="b.packer"><span>打包人:</span> {{ b.packer }}</div>
              <div class="label-actions">
                <el-button size="small" @click="viewLabel(b)">查看详情</el-button>
                <el-button size="small" type="warning" :disabled="currentOrder && currentOrder.locked === 1" @click="openEditBundle(b)">编辑</el-button>
                <el-button size="small" type="primary" @click="printLabel(b)">打印</el-button>
              </div>
            </el-card>
          </el-col>
        </el-row>
        <div v-if="filteredLabelBundles.length > labelsShownBundles.length" style="color:#909399;font-size:12px;padding:6px 0">
          捆包较多，仅显示前 {{ labelsShownBundles.length }} 捆
        </div>
        <el-empty v-if="bundles.length > 0 && labelsShownBundles.length === 0" description="没有匹配的捆包" :image-size="80"></el-empty>
      </div>

      <!-- 数据导入 -->
      <div v-if="view === 'import'">
        <el-card>
          <template #header><b>Excel 数据导入</b></template>
          <el-steps :active="importStep" finish-status="success" align-center style="margin-bottom: 24px">
            <el-step title="上传文件"></el-step>
            <el-step title="预览数据"></el-step>
            <el-step title="确认导入"></el-step>
          </el-steps>

          <div v-if="importStep === 0">
            <el-form label-width="100px" style="max-width: 600px">
              <el-form-item label="导入模板">
                <el-select v-model="importForm.templateId" style="width: 100%">
                  <el-option v-for="t in templates" :key="t.id" :label="t.name" :value="t.id"></el-option>
                </el-select>
              </el-form-item>
              <el-form-item label="Excel文件">
                <div style="width:100%">
                  <div
                    @dragover.prevent="isDraggingImport = true"
                    @dragleave.prevent="isDraggingImport = false"
                    @drop.prevent="onImportDrop"
                    :style="{border:'2px dashed '+ (isDraggingImport ? '#409EFF' : '#dcdfe6'), borderRadius:'8px', padding:'28px 16px', textAlign:'center', cursor:'pointer', background: isDraggingImport ? '#ecf5ff' : '#fafafa', transition:'all 0.2s'}"
                    @click="$refs.importFileInput.click()"
                  >
                    <div style="font-size:40px;line-height:1;color:#c0c4cc">📄</div>
                    <div style="margin-top:6px;color:#606266;font-size:14px">点击选择文件，或把 xlsx 文件拖到这里</div>
                    <div style="color:#909399;font-size:12px;margin-top:4px">经「料单预处理」导出的油漆/免漆文件都可以直接导入</div>
                  </div>
                  <input type="file" ref="importFileInput" accept=".xlsx,.xls,.csv" style="display:none" @change="handleImportFileChange" />
                  <div v-if="importFile" style="margin-top:8px;color:#409EFF;font-size:13px">✓ 已选择：{{ importFile.name }}（{{ (importFile.size/1024).toFixed(1) }} KB）</div>
                </div>
              </el-form-item>
              <el-form-item label="订单号"><el-input v-model="importForm.order_no" placeholder="选择文件后自动填入（D6 工厂单号）"></el-input></el-form-item>
              <el-form-item label="订单名称"><el-input v-model="importForm.order_name" placeholder="选择文件后自动填入（D5 项目地址）"></el-input></el-form-item>
              <el-form-item label="客户"><el-input v-model="importForm.customer" placeholder="选择文件后自动填入（D7 客户名称）"></el-input></el-form-item>
              <el-form-item label="设计师"><el-input v-model="importForm.designer" placeholder="选择文件后自动填入（D8 设计师）"></el-input></el-form-item>
              <el-form-item label="区域"><el-input v-model="importForm.area"></el-input></el-form-item>
            </el-form>
            <div style="text-align: center; margin-top: 20px">
              <el-button type="primary" @click="doPreviewImport" :disabled="!importFile">下一步: 预览</el-button>
            </div>
          </div>

          <div v-if="importStep === 1">
            <el-alert v-if="importErrors.length" type="error" :title="'数据校验发现 ' + importErrors.length + ' 个错误（错误存在时不能导入，请修改Excel后重新预览）'" style="margin-bottom: 16px">
              <div v-for="(err, i) in importErrors.slice(0, 10)" :key="'e'+i">{{ err }}</div>
            </el-alert>
            <el-alert v-if="importWarnings.length" type="warning" :title="'有 ' + importWarnings.length + ' 个空单元格已按默认值导入，不影响导入，请核对'" style="margin-bottom: 16px">
              <div v-for="(w, i) in importWarnings.slice(0, 10)" :key="'w'+i">{{ w }}</div>
            </el-alert>
            <el-table :data="importItems" border stripe max-height="400" empty-text="无数据">
              <el-table-column type="index" label="序号" width="60"></el-table-column>
              <el-table-column prop="panel_no" label="板件编号" width="120"></el-table-column>
              <el-table-column prop="panel_name" label="板件名称" width="140"></el-table-column>
              <el-table-column prop="area" label="区域" width="90"></el-table-column>
              <el-table-column prop="length" label="长" width="80"></el-table-column>
              <el-table-column prop="width" label="宽" width="80"></el-table-column>
              <el-table-column prop="thickness" label="厚" width="80"></el-table-column>
              <el-table-column prop="material" label="材质" width="100"></el-table-column>
              <el-table-column prop="color" label="颜色" width="100"></el-table-column>
              <el-table-column prop="quantity" label="数量" width="70"></el-table-column>
              <el-table-column prop="barcode" label="条形码" width="130"></el-table-column>
              <el-table-column prop="process_note" label="加工备注"></el-table-column>
            </el-table>
            <div style="margin-top: 16px; text-align: center">
              <el-button @click="importStep = 0">上一步</el-button>
              <el-button type="primary" @click="checkDupBarcodesAndConfirm" :disabled="importErrors.length > 0">确认导入 ({{ importItems.length }} 条)</el-button>
            </div>
          </div>

          <div v-if="importStep === 2" style="text-align: center; padding: 40px">
            <div style="font-size: 60px; color: #67c23a">✅</div>
            <h2 style="margin: 16px 0">导入成功！</h2>
            <p>共导入 {{ importResultCount }} 条板件数据</p>
            <div style="margin-top: 20px">
              <el-button type="primary" @click="viewImportedOrder">查看订单</el-button>
              <el-button @click="resetImport">继续导入</el-button>
            </div>
          </div>
        </el-card>
      </div>

      <!-- 料单预处理 -->
      <div v-if="view === 'preprocess'">
        <el-card>
          <template #header><b>料单预处理</b>　<span style="color:#909399;font-size:13px">把拆单系统导出的原始料单自动清洗 + 按材质分拣，导出两个干净文件供车间导入</span></template>

          <el-steps :active="preProcess.step" finish-status="success" align-center style="margin-bottom:24px">
            <el-step title="选择文件"></el-step>
            <el-step title="预览分配"></el-step>
            <el-step title="导出文件"></el-step>
          </el-steps>

          <!-- 步骤一：选文件 -->
          <div v-if="preProcess.step === 0">
            <el-upload drag accept=".xlsx,.xls" :auto-upload="false" :on-change="onPreProcessFile" :show-file-list="false">
              <div style="font-size:48px;color:#c0c4cc">📄</div>
              <div style="margin-top:8px">拖拽或点击选择拆单系统导出的 Excel 文件</div>
              <template #tip><div style="color:#909399;font-size:12px;margin-top:8px">支持 .xlsx 格式，自动识别表头和板件数据行</div></template>
            </el-upload>
          </div>

          <!-- 步骤二：预览+分配 -->
          <div v-if="preProcess.step === 1">
            <el-alert type="success" :closable="false" style="margin-bottom:12px">
              <template #title>
                订单信息（导出时写入 D5~D8，导入打包系统将自动填充）：
                <b>单号 {{ preProcess.meta.d6 || '（未识别）' }}</b> ｜
                {{ preProcess.meta.d5 || '（未识别项目地址）' }} ｜
                客户：<b>{{ preProcess.meta.d7 || '（未识别）' }}</b> ｜
                设计师：<b>{{ preProcess.meta.d8 || '（未识别）' }}</b>
              </template>
            </el-alert>
            <div style="margin-bottom:16px;display:flex;align-items:center;gap:12px">
              <span style="color:#67c23a;font-weight:bold">✅ 识别到 {{ preProcess.rows.length }} 块板件</span>
              <el-divider direction="vertical"></el-divider>
              <span style="font-size:13px;color:#606263">油漆：<b style="color:#e6a23c">{{ preProcessPaintCount }}</b> 块 | 免漆：<b style="color:#409eff">{{ preProcess.rows.length - preProcessPaintCount }}</b> 块</span>
            </div>
            <div style="margin-bottom:12px">
              <el-button size="small" @click="preProcessAssignAll('paint')">全部设为油漆</el-button>
              <el-button size="small" @click="preProcessAssignAll('laminate')">全部设为免漆</el-button>
              <el-select v-model="preProcess.batchMaterial" placeholder="按材质批量分配" size="small" style="width:200px;margin-left:12px" @change="preProcessBatchAssign">
                <el-option v-for="m in preProcessMaterials" :key="m" :label="m" :value="m"></el-option>
              </el-select>
            </div>
            <el-table :data="preProcess.rows" border size="small" style="width:100%" max-height="500">
              <el-table-column label="板号" prop="panel_no" width="70"></el-table-column>
              <el-table-column label="名称" prop="panel_name" width="160" show-overflow-tooltip></el-table-column>
              <el-table-column label="材质" prop="material" width="130" show-overflow-tooltip></el-table-column>
              <el-table-column label="颜色" prop="color" width="90"></el-table-column>
              <el-table-column label="长(mm)" prop="length" width="80"></el-table-column>
              <el-table-column label="宽(mm)" prop="width" width="80"></el-table-column>
              <el-table-column label="厚(mm)" prop="thickness" width="70"></el-table-column>
              <el-table-column label="数量" prop="quantity" width="60"></el-table-column>
              <el-table-column label="条码" prop="barcode" width="130" show-overflow-tooltip></el-table-column>
              <el-table-column label="分配" width="160" fixed="right">
                <template #default="{ row }">
                  <el-button size="small" :type="row._cat === 'paint' ? 'warning' : 'info'" link @click="row._cat = 'paint'">油漆</el-button>
                  <el-button size="small" :type="row._cat === 'laminate' ? 'primary' : 'info'" link @click="row._cat = 'laminate'">免漆</el-button>
                </template>
              </el-table-column>
            </el-table>
            <div style="margin-top:16px;text-align:center">
              <el-button @click="preProcess.step = 0">重新选文件</el-button>
              <el-button type="primary" @click="preProcess.step = 2">下一步：导出</el-button>
            </div>
          </div>

          <!-- 步骤三：导出 -->
          <div v-if="preProcess.step === 2">
            <el-descriptions :column="1" border style="margin-bottom:16px">
              <el-descriptions-item label="工厂单号（D6）">{{ preProcess.meta.d6 || '（未识别）' }}</el-descriptions-item>
              <el-descriptions-item label="项目地址（D5）">{{ preProcess.meta.d5 || '（未识别）' }}</el-descriptions-item>
              <el-descriptions-item label="客户（D7）">{{ preProcess.meta.d7 || '（未识别）' }}</el-descriptions-item>
              <el-descriptions-item label="设计师（D8）">{{ preProcess.meta.d8 || '（未识别）' }}</el-descriptions-item>
              <el-descriptions-item label="油漆文件">{{ preProcessPaintCount }} 块板件</el-descriptions-item>
              <el-descriptions-item label="免漆文件">{{ preProcess.rows.length - preProcessPaintCount }} 块板件</el-descriptions-item>
            </el-descriptions>
            <div v-if="preProcessPaintCount === 0 || (preProcess.rows.length - preProcessPaintCount) === 0" style="color:#e6a23c;margin-bottom:12px">
              ⚠️ 某一侧没有板件，该侧的文件不会生成
            </div>
            <div style="text-align:center">
              <el-button @click="preProcess.step = 1">返回调整</el-button>
              <el-button type="primary" size="large" @click="exportPreProcessed">导出 Excel 文件</el-button>
            </div>
          </div>
        </el-card>
      </div>

      <!-- 系统设置 -->
      <div v-if="view === 'settings'">
        <el-card>
          <template #header><b>系统设置</b></template>
          <el-tabs v-model="settingsTab">
            <el-tab-pane label="纸皮设置" name="cardboard">
              <el-form label-width="150px" style="max-width: 500px">
                <el-form-item label="大纸皮长度 (mm)">
                  <el-input-number v-model="cardboardLength" :min="100" :max="5000" style="width: 100%"></el-input-number>
                </el-form-item>
                <el-form-item label="大纸皮宽度 (mm)">
                  <el-input-number v-model="cardboardWidth" :min="100" :max="5000" style="width: 100%"></el-input-number>
                </el-form-item>
                <el-form-item label="每捆最大层数">
                  <el-input-number v-model="settingMaxLayers" :min="1" :max="10" style="width: 100%"></el-input-number>
                </el-form-item>
                <el-form-item>
                  <el-button type="primary" @click="saveCardboard">保存</el-button>
                </el-form-item>
              </el-form>
            </el-tab-pane>

            <el-tab-pane label="标签打印" name="label">
              <el-form label-width="130px" style="max-width: 560px">
                <el-form-item label="常用尺寸">
                  <el-button-group>
                    <el-button @click="applyLabelPreset(100,100)">100×100</el-button>
                    <el-button @click="applyLabelPreset(80,80)">80×80</el-button>
                    <el-button @click="applyLabelPreset(80,60)">80×60</el-button>
                    <el-button @click="applyLabelPreset(60,40)">60×40</el-button>
                    <el-button @click="applyLabelPreset(50,30)">50×30</el-button>
                  </el-button-group>
                  <span style="color:#909399;font-size:12px;margin-left:10px">单位 mm，点一下快速填入</span>
                </el-form-item>
                <el-form-item label="标签宽度 (mm)">
                  <el-input-number v-model="labelWidthMm" :min="20" :max="300" :step="5" style="width:100%"></el-input-number>
                </el-form-item>
                <el-form-item label="标签高度 (mm)">
                  <el-input-number v-model="labelHeightMm" :min="20" :max="300" :step="5" style="width:100%"></el-input-number>
                </el-form-item>
                <el-form-item>
                  <el-button type="primary" @click="saveLabelSettings">保存</el-button>
                </el-form-item>
                <el-divider content-position="left">板件小标签（75×45，贴小板用）</el-divider>
                <el-form-item label="标签出纸方向">
                  <el-radio-group v-model="panelLabelOrient" @change="savePanelLabelOrient">
                    <el-radio value="h" label="h">横向 75×45（纸卷宽 75mm）</el-radio>
                    <el-radio value="v" label="v">纵向 45×75（纸卷宽 45mm）</el-radio>
                  </el-radio-group>
                </el-form-item>
                <el-alert type="warning" :closable="false"
                  title="打印预览正常、但实际打出来标签变成竖的、右边内容被裁掉，说明标签机纸卷宽度是 45mm，请改选「纵向 45×75」。切换后重新打印即可，无需重启。">
                </el-alert>
                <el-alert type="info" :closable="false" style="margin-top:8px"
                  title="打印时浏览器会弹出打印窗口：纸张选与标签一致的尺寸（如 80×80mm），边距选「无」，缩放选「100%/默认」，内容会按标签大小自动等比缩放。保存后所有标签打印都按此尺寸出。">
                </el-alert>
              </el-form>
            </el-tab-pane>

            <el-tab-pane label="语音播报" name="voice">
              <el-form label-width="120px" style="max-width: 680px">
                <el-form-item label="语音播报">
                  <el-switch v-model="voiceEnabled" @change="saveVoiceSettings"></el-switch>
                  <span style="margin-left:10px;color:#909399;font-size:12px">扫码后自动语音播报（浏览器自带语音，无需联网，音量跟系统）</span>
                </el-form-item>
                <el-form-item label="播报内容">
                  <el-input v-model="voiceTemplate" type="textarea" :rows="2" placeholder="例如：{panel_name}，备注：{process_note}"></el-input>
                  <div style="color:#909399;font-size:12px;margin-top:4px;line-height:1.8">
                    可插入清单字段（花括号原样复制）：<br>
                    {area}区域　{panel_no}编号　{panel_name}名称　{length}长　{width}宽　{thickness}厚　{quantity}数量<br>
                    {process_note}加工备注　{material}材料　{color}颜色　{d1}~{d20}备用字段
                  </div>
                </el-form-item>
                <el-form-item>
                  <el-button type="primary" @click="saveVoiceSettings">保存</el-button>
                  <el-button @click="testVoice">🔊 试听</el-button>
                </el-form-item>
                <el-alert type="info" :closable="false" style="margin-top:8px"
                  title="常用方案：想提醒工人检查加工事项，可设为「{panel_name}，{process_note}」——有备注的板件会念出备注内容，没备注的只念板件名称。也可只填固定文字如「扫码成功」。">
                </el-alert>
              </el-form>
            </el-tab-pane>

            <el-tab-pane label="导入模板" name="template">
              <div style="margin-bottom: 16px">
                <el-button type="primary" @click="openTemplateDialog()">➕ 新建模板</el-button>
              </div>
              <el-table :data="templates" border stripe empty-text="暂无模板">
                <el-table-column prop="name" label="模板名称" width="200"></el-table-column>
                <el-table-column label="是否默认" width="100">
                  <template #default="{ row }">
                    <el-tag v-if="row.is_default === 1" type="success">默认</el-tag>
                  </template>
                </el-table-column>
                <el-table-column label="操作" width="200">
                  <template #default="{ row }">
                    <el-button size="small" @click="openTemplateDialog(row)">编辑</el-button>
                    <el-button size="small" type="danger" link @click="removeTemplate(row)">删除</el-button>
                  </template>
                </el-table-column>
              </el-table>
            </el-tab-pane>

            <el-tab-pane label="安全设置" name="security">
              <el-form label-width="110px" style="max-width: 560px">
                <el-form-item label="操作员姓名">
                  <el-input v-model="operatorName" placeholder="当前使用人姓名，将记入操作日志" style="max-width:260px"></el-input>
                </el-form-item>
                <el-form-item>
                  <el-button @click="saveOperator">保存姓名</el-button>
                </el-form-item>
                <el-divider content-position="left">管理密码</el-divider>
                <el-form-item label="当前状态">
                  <el-tag :type="hasAdminPwd ? 'success' : 'info'">{{ hasAdminPwd ? '已设置' : '未设置' }}</el-tag>
                  <span style="margin-left:10px;color:#909399;font-size:12px">设置后：删除订单、彻底删除回收站数据、恢复备份、解锁订单、清空日志均需输入密码</span>
                </el-form-item>
                <el-form-item v-if="hasAdminPwd" label="原密码"><el-input v-model="pwdForm.old" type="password" show-password style="max-width:260px"></el-input></el-form-item>
                <el-form-item label="新密码"><el-input v-model="pwdForm.new1" type="password" show-password placeholder="至少4位" style="max-width:260px"></el-input></el-form-item>
                <el-form-item label="确认新密码"><el-input v-model="pwdForm.new2" type="password" show-password style="max-width:260px"></el-input></el-form-item>
                <el-form-item>
                  <el-button type="primary" @click="saveAdminPwd">{{ hasAdminPwd ? '修改密码' : '设置密码' }}</el-button>
                  <el-button v-if="hasAdminPwd" type="text" style="margin-left:12px;color:#e6a23c" @click="resetAdminPwd">忘记密码？</el-button>
                </el-form-item>
                <el-alert type="info" :closable="false" title="建议由负责人设置并保管管理密码；工人日常扫码、打捆、打印标签不受影响。"></el-alert>
              </el-form>
            </el-tab-pane>

            <el-tab-pane label="操作日志" name="logs">
              <div style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center">
                <span style="color:#909399;font-size:13px">记录导入、打捆、删除、解锁等关键操作，最多保留500条</span>
                <el-button size="small" type="danger" link @click="clearLogs">清空日志</el-button>
              </div>
              <el-table :data="logList" border stripe size="small" max-height="480" empty-text="暂无日志">
                <el-table-column type="index" label="#" width="55"></el-table-column>
                <el-table-column label="时间" width="170">
                  <template #default="{ row }">{{ formatDate(row.time) }}</template>
                </el-table-column>
                <el-table-column prop="action" label="操作" width="120"></el-table-column>
                <el-table-column prop="detail" label="详情"></el-table-column>
                <el-table-column prop="operator" label="操作员" width="110"></el-table-column>
              </el-table>
            </el-tab-pane>

            <el-tab-pane label="数据备份" name="backup">
              <el-form label-width="150px" style="max-width: 760px">
                <el-form-item label="自动备份">
                  <el-switch :model-value="autoBackupEnabled" @change="toggleAutoBackup"></el-switch>
                  <span style="margin-left:10px;color:#909399;font-size:12px">建议保持开启。打捆、导入、删除后系统自动留存备份，不需要人工记得导出</span>
                </el-form-item>
                <el-form-item v-if="!deskMode" label="云盘/U盘备份">
                  <el-button type="primary" @click="pickAutoBackupFile">📂 选择自动备份文件位置</el-button>
                  <span style="margin-left:10px;font-size:13px">
                    <el-tag v-if="autoBackupTargetName" type="success" size="small">本次已选：{{ autoBackupTargetName }}</el-tag>
                    <el-tag v-else type="warning" size="small">未选择（点按钮设置）</el-tag>
                  </span>
                  <div style="color:#909399;font-size:12px;margin-top:6px;line-height:1.8">
                    建议选在 <b>WPS 云盘同步文件夹</b> 或 <b>U 盘</b>：打完捆数据自动写进同一个文件（不产生多个副本），云盘文件会自动上传，电脑损坏也不丢记录。<br>
                    浏览器安全限制：<b>每次重新打开软件后需要点上方黄色提示条再选一次该文件</b>（选同一个文件、确认覆盖即可；不想每天点，可改用同目录下的桌面版）。<br>
                    WPS 云盘位置：在弹出的窗口左侧找「WPS云盘 / WPS网盘」；若找不到，先打开 WPS → 设置 → 开启「文档自动同步」。
                  </div>
                </el-form-item>
                <el-form-item v-if="deskMode" label="自动备份位置">
                  <el-tag type="success" size="default" style="max-width:520px">{{ deskBackupDir }}\打包软件数据备份.json</el-tag>
                  <el-button size="small" type="primary" plain style="margin-left:10px" :loading="changingBackupDir" @click="changeBackupDir">📂 更改位置</el-button>
                  <div style="color:#909399;font-size:12px;margin-top:6px;line-height:1.8">
                    方法A（推荐，本地盘/映射盘）：点「更改位置」后，屏幕会弹出文件夹选择窗口（可能被本窗口挡住，留意屏幕中间或任务栏），选好新文件夹点「确定」，立即生效。<br>
                    方法B（网络共享盘）：直接粘贴 UNC 路径（例如 <code>\\Server\生产作业单</code>）到下方输入框，点「应用」立即生效。
                  </div>
                  <div style="margin-top:8px;display:flex;align-items:center;gap:8px">
                    <el-input size="small" style="max-width:480px" placeholder="粘贴完整路径，例如 \\Server\生产作业单 或 Z:\备份" v-model="backupDirInput" clearable />
                    <el-button size="small" type="success" plain :loading="changingBackupDir" @click="setBackupDirManual">✓ 应用路径</el-button>
                  </div>
                </el-form-item>
                <el-form-item v-if="!deskMode" label="本机自动快照">
                  <span style="color:#606266;font-size:13px">开启自动备份后，系统每天会自动在浏览器「下载」文件夹留存一份带日期的备份（每天最多一到两份），这是第二重保险；可定期将下载文件夹里最新的备份剪切到 U 盘归档。</span>
                </el-form-item>
              </el-form>
              <el-divider content-position="left">手动备份 / 换电脑恢复</el-divider>
              <el-space size="large" wrap>
                <el-button type="primary" @click="doBackup">📤 立即导出备份文件</el-button>
                <el-button type="success" @click="triggerBackupInput">📥 恢复备份</el-button>
                <input type="file" ref="backupInput" accept=".json" style="display:none" @change="doRestore" />
              </el-space>
              <el-alert type="info" :closable="false" style="margin-top:16px"
                title="换电脑使用：把 app 文件夹复制到新电脑，再在本页点「恢复备份」选择备份文件（云盘里或 U 盘里均可），全部订单和打包记录即恢复。">
              </el-alert>
            </el-tab-pane>
          </el-tabs>
        </el-card>
      </div>

    </el-main>
  </el-container>
</el-container>

<!-- 订单对话框 -->
<div v-if="orderDialog.visible" class="my-mask" @click.self="orderDialog.visible = false">
  <div class="my-dialog" style="width:500px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">{{ orderDialog.id ? '编辑订单' : '新建订单' }}</span>
      <span class="my-dialog-close" @click="orderDialog.visible = false">✕</span>
    </div>
    <div class="my-dialog-body">
      <el-form :model="orderDialog" label-width="80px">
        <el-form-item label="订单号"><el-input v-model="orderDialog.order_no"></el-input></el-form-item>
        <el-form-item label="订单名称"><el-input v-model="orderDialog.order_name"></el-input></el-form-item>
        <el-form-item label="客户"><el-input v-model="orderDialog.customer"></el-input></el-form-item>
        <el-form-item label="设计师"><el-input v-model="orderDialog.designer"></el-input></el-form-item>
        <el-form-item label="备注"><el-input v-model="orderDialog.remark" type="textarea" :rows="2"></el-input></el-form-item>
      </el-form>
    </div>
    <div class="my-dialog-footer">
      <el-button @click="orderDialog.visible = false">取消</el-button>
      <el-button type="primary" @click="saveOrder">确定</el-button>
    </div>
  </div>
</div>

<!-- 打包备注（给车间打包的人看，随时可编辑，不受锁定限制） -->
<div v-if="packRemarkDialog.visible" class="my-mask" @click.self="packRemarkDialog.visible = false">
  <div class="my-dialog" style="width:520px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">打包备注：{{ packRemarkDialog.order_no }} - {{ packRemarkDialog.order_name }}</span>
      <span class="my-dialog-close" @click="packRemarkDialog.visible = false">✕</span>
    </div>
    <div class="my-dialog-body">
      <el-input v-model="packRemarkDialog.text" type="textarea" :rows="5" maxlength="500" show-word-limit
        placeholder="例如：这套板件先打包、五金单独放纸箱、易碎面朝上……（车间打包人员可见）"></el-input>
      <div style="margin-top:14px;text-align:right">
        <el-button @click="packRemarkDialog.visible = false">取消</el-button>
        <el-button type="primary" @click="savePackRemark">保存</el-button>
      </div>
    </div>
  </div>
</div>

<!-- 查看完整订单（跨两台电脑合并，只读） -->
<div v-if="fullOrderView.visible" class="my-mask" @click.self="fullOrderView.visible = false">
  <div class="my-dialog" style="width:960px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">完整订单视图：{{ fullOrderView.order_no }} - {{ fullOrderView.order_name }}</span>
      <span class="my-dialog-close" @click="fullOrderView.visible = false">✕</span>
    </div>
    <div class="my-dialog-body" style="max-height:70vh;overflow:auto">
      <el-alert type="info" :closable="false" style="margin-bottom:12px">
        <template #title>
          本机（<b style="color:#409eff">蓝色</b>）与对方电脑（<b style="color:#e6a23c">橙色</b>）的板件和捆包合并展示，仅供查看，不修改任何数据。
          客户：{{ fullOrderView.customer || '-' }}　设计师：{{ fullOrderView.designer || '-' }}
        </template>
      </el-alert>
      <el-descriptions :column="4" border size="small" style="margin-bottom:16px">
        <el-descriptions-item label="本机板件">{{ fullOrderView.localPanels.length }} 块</el-descriptions-item>
        <el-descriptions-item label="对方板件">{{ fullOrderView.otherPanels.length }} 块</el-descriptions-item>
        <el-descriptions-item label="本机捆包">{{ fullOrderView.localBundles.length }} 包</el-descriptions-item>
        <el-descriptions-item label="对方捆包">{{ fullOrderView.otherBundles.length }} 包</el-descriptions-item>
      </el-descriptions>
      <h4 style="margin:8px 0">板件明细（本机 {{ fullOrderView.localPanels.length }} 块 + 对方 {{ fullOrderView.otherPanels.length }} 块）</h4>
      <el-table :data="[...fullOrderView.localPanels.map(p=>({...p,_src:'本机'})), ...fullOrderView.otherPanels.map(p=>({...p,_src:'对方'}))]" border size="small" max-height="260" style="margin-bottom:16px">
        <el-table-column label="来源" width="70">
          <template #default="{ row }">
            <el-tag size="small" :type="row._src === '本机' ? 'primary' : 'warning'">{{ row._src }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="panel_no" label="编号" width="70"></el-table-column>
        <el-table-column prop="panel_name" label="名称" width="120" show-overflow-tooltip></el-table-column>
        <el-table-column prop="area" label="区域" width="120" show-overflow-tooltip></el-table-column>
        <el-table-column prop="length" label="高" width="60"></el-table-column>
        <el-table-column prop="width" label="宽" width="60"></el-table-column>
        <el-table-column prop="thickness" label="厚" width="50"></el-table-column>
        <el-table-column prop="material" label="材质" width="130" show-overflow-tooltip></el-table-column>
        <el-table-column prop="quantity" label="数量" width="55"></el-table-column>
        <el-table-column label="状态" width="70">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === '已打包' ? 'success' : 'info'">{{ row.status || '待打包' }}</el-tag>
          </template>
        </el-table-column>
      </el-table>
      <h4 style="margin:8px 0">捆包明细（本机 {{ fullOrderView.localBundles.length }} 包 + 对方 {{ fullOrderView.otherBundles.length }} 包）</h4>
      <el-table :data="[...fullOrderView.localBundles.map(b=>({...b,_src:'本机'})), ...fullOrderView.otherBundles.map(b=>({...b,_src:'对方'}))]" border size="small" max-height="260">
        <el-table-column label="来源" width="70">
          <template #default="{ row }">
            <el-tag size="small" :type="row._src === '本机' ? 'primary' : 'warning'">{{ row._src }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="bundle_no" label="捆号" width="80"></el-table-column>
        <el-table-column label="尺寸(长×宽×高)" width="150">
          <template #default="{ row }">{{ row.length }}×{{ row.width }}×{{ row.height }}</template>
        </el-table-column>
        <el-table-column label="纸皮(长×宽)" width="140">
          <template #default="{ row }">{{ row.cardboard_length }}×{{ row.cardboard_width }}</template>
        </el-table-column>
        <el-table-column prop="panel_count" label="板件数" width="70"></el-table-column>
        <el-table-column prop="packer" label="打包人" width="90"></el-table-column>
        <el-table-column label="打包时间" width="160">
          <template #default="{ row }">{{ row.packed_at ? new Date(row.packed_at).toLocaleString('zh-CN') : '-' }}</template>
        </el-table-column>
      </el-table>
    </div>
    <div class="my-dialog-footer">
      <el-button type="primary" @click="fullOrderView.visible = false">关闭</el-button>
    </div>
  </div>
</div>

<!-- 板件对话框 -->
<div v-if="panelDialog.visible" class="my-mask" @click.self="panelDialog.visible = false">
  <div class="my-dialog" style="width:600px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">{{ panelDialog.id ? '编辑板件' : '添加板件' }}</span>
      <span class="my-dialog-close" @click="panelDialog.visible = false">✕</span>
    </div>
    <div class="my-dialog-body">
      <el-form :model="panelDialog" label-width="80px">
        <el-form-item label="板件编号"><el-input v-model="panelDialog.panel_no"></el-input></el-form-item>
        <el-form-item label="板件名称"><el-input v-model="panelDialog.panel_name"></el-input></el-form-item>
        <el-form-item label="区域"><el-input v-model="panelDialog.area" placeholder="如：主卧/客厅/书房，便于分拣扫码"></el-input></el-form-item>
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="长"><el-input-number v-model="panelDialog.length" :min="0" style="width:100%"></el-input-number></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="宽"><el-input-number v-model="panelDialog.width" :min="0" style="width:100%"></el-input-number></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="厚"><el-input-number v-model="panelDialog.thickness" :min="0" style="width:100%"></el-input-number></el-form-item></el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12"><el-form-item label="材质"><el-input v-model="panelDialog.material"></el-input></el-form-item></el-col>
          <el-col :span="12"><el-form-item label="颜色"><el-input v-model="panelDialog.color"></el-input></el-form-item></el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="数量"><el-input-number v-model="panelDialog.quantity" :min="1" style="width:100%"></el-input-number></el-form-item></el-col>
          <el-col :span="16"><el-form-item label="条形码"><el-input v-model="panelDialog.barcode"></el-input></el-form-item></el-col>
        </el-row>
        <el-form-item label="加工备注"><el-input v-model="panelDialog.process_note" type="textarea" :rows="2"></el-input></el-form-item>
      </el-form>
    </div>
    <div class="my-dialog-footer">
      <el-button @click="panelDialog.visible = false">取消</el-button>
      <el-button type="primary" @click="savePanel">确定</el-button>
    </div>
  </div>
</div>

<!-- 手动打捆对话框 -->
<div v-if="manualBundleDialog.visible" class="my-mask" @click.self="manualBundleDialog.visible = false">
  <div class="my-dialog" style="width:500px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">手动打捆</span>
      <span class="my-dialog-close" @click="manualBundleDialog.visible = false">✕</span>
    </div>
    <div class="my-dialog-body">
      <el-form label-width="80px">
        <el-form-item label="捆号"><el-input v-model="manualBundleDialog.bundleNo" placeholder="留空自动生成"></el-input></el-form-item>
        <el-form-item label="打包人"><el-input v-model="manualBundleDialog.packer"></el-input></el-form-item>
      </el-form>
      <div style="margin-bottom: 12px">已选板件: {{ selectedPanels.length }} 块</div>
      <el-table :data="selectedPanels" border size="small" max-height="200" empty-text=" ">
        <el-table-column prop="panel_no" label="编号" width="100"></el-table-column>
        <el-table-column prop="panel_name" label="名称" width="120"></el-table-column>
        <el-table-column label="尺寸" width="140">
          <template #default="{ row }">{{ row.length }}×{{ row.width }}×{{ row.thickness }}</template>
        </el-table-column>
        <el-table-column prop="quantity" label="数量" width="60"></el-table-column>
      </el-table>
    </div>
    <div class="my-dialog-footer">
      <el-button @click="manualBundleDialog.visible = false">取消</el-button>
      <el-button type="primary" @click="doManualBundle" :disabled="selectedPanels.length === 0">确定打捆</el-button>
    </div>
  </div>
</div>

<!-- 编辑捆包对话框（拆包加板/减板，捆号不变） -->
<div v-if="editBundleDialog.visible && editBundleDialog.bundle" class="my-mask" @click.self="editBundleDialog.visible = false">
  <div class="my-dialog" style="width:960px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">编辑捆包 {{ editBundleDialog.bundle.bundle_no }}</span>
      <span class="my-dialog-close" @click="editBundleDialog.visible = false">✕</span>
    </div>
    <div class="my-dialog-body">
      <el-alert type="warning" :closable="false" style="margin-bottom:12px"
        title="捆号保持不变。加板/移板后尺寸和纸皮自动重算，改完请重新打印标签贴到包装上。"></el-alert>
      <div style="margin-bottom:10px">
        <el-tag type="success">{{ editBundleDialog.bundle.bundle_no }}</el-tag>
        <span style="margin-left:8px">{{ editBundleDialog.bundle.panel_count }} 块　尺寸 {{ editBundleDialog.bundle.length }}×{{ editBundleDialog.bundle.width }}×{{ editBundleDialog.bundle.height }}mm　纸皮 {{ editBundleDialog.bundle.cardboard_length }}×{{ editBundleDialog.bundle.cardboard_width }}mm</span>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
        <div style="font-weight:bold">本捆板件（点"移出"退回待打包）</div>
        <el-input v-model="editBundleDialog.bundleSearch" size="small" placeholder="搜索 编号/名称/高/宽/厚/条码/D1~D4" style="width:220px" clearable></el-input>
      </div>
      <el-table :data="editBundleItemsShown" border size="small" max-height="200" empty-text=" ">
        <el-table-column prop="panel.panel_no" label="编号" width="70"></el-table-column>
        <el-table-column prop="panel.panel_name" label="名称" min-width="100"></el-table-column>
        <el-table-column prop="panel.length" label="高" width="65"></el-table-column>
        <el-table-column prop="panel.width" label="宽" width="65"></el-table-column>
        <el-table-column prop="panel.thickness" label="厚" width="50"></el-table-column>
        <el-table-column prop="panel.barcode" label="条码" min-width="95" show-overflow-tooltip>
          <template #default="{ row }">{{ row.panel.barcode || '' }}</template>
        </el-table-column>
        <el-table-column label="D1" min-width="60" show-overflow-tooltip>
          <template #default="{ row }">{{ row.panel.d1 || '' }}</template>
        </el-table-column>
        <el-table-column label="D2" min-width="60" show-overflow-tooltip>
          <template #default="{ row }">{{ row.panel.d2 || '' }}</template>
        </el-table-column>
        <el-table-column label="D3" min-width="70" show-overflow-tooltip>
          <template #default="{ row }">{{ row.panel.d3 || '' }}</template>
        </el-table-column>
        <el-table-column label="D4" min-width="70" show-overflow-tooltip>
          <template #default="{ row }">{{ row.panel.d4 || '' }}</template>
        </el-table-column>
        <el-table-column prop="quantity" label="数量" width="55"></el-table-column>
        <el-table-column label="操作" width="65">
          <template #default="{ row }">
            <el-button size="small" type="danger" link @click="removeBundleItem(row)">移出</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div style="display:flex;align-items:center;justify-content:space-between;margin:12px 0 6px">
        <div style="font-weight:bold">待打包板件（点"加入"放进本捆）</div>
        <el-input v-model="editBundleDialog.pendingSearch" size="small" placeholder="搜索 编号/名称/高/宽/厚/条码/D1~D4" style="width:220px" clearable></el-input>
      </div>
      <el-table :data="editBundlePendingShown" border size="small" max-height="200" empty-text="没有待打包板件">
        <el-table-column prop="panel_no" label="编号" width="70"></el-table-column>
        <el-table-column prop="panel_name" label="名称" min-width="100"></el-table-column>
        <el-table-column prop="length" label="高" width="65"></el-table-column>
        <el-table-column prop="width" label="宽" width="65"></el-table-column>
        <el-table-column prop="thickness" label="厚" width="50"></el-table-column>
        <el-table-column prop="barcode" label="条码" min-width="95" show-overflow-tooltip>
          <template #default="{ row }">{{ row.barcode || '' }}</template>
        </el-table-column>
        <el-table-column label="D1" min-width="60" show-overflow-tooltip>
          <template #default="{ row }">{{ row.d1 || '' }}</template>
        </el-table-column>
        <el-table-column label="D2" min-width="60" show-overflow-tooltip>
          <template #default="{ row }">{{ row.d2 || '' }}</template>
        </el-table-column>
        <el-table-column label="D3" min-width="70" show-overflow-tooltip>
          <template #default="{ row }">{{ row.d3 || '' }}</template>
        </el-table-column>
        <el-table-column label="D4" min-width="70" show-overflow-tooltip>
          <template #default="{ row }">{{ row.d4 || '' }}</template>
        </el-table-column>
        <el-table-column prop="quantity" label="数量" width="55"></el-table-column>
        <el-table-column label="操作" width="65">
          <template #default="{ row }">
            <el-button size="small" type="primary" link @click="addPanelToBundle(row)">加入</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>
    <div class="my-dialog-footer">
      <el-button type="primary" @click="editBundleDialog.visible = false">完成</el-button>
    </div>
  </div>
</div>

<!-- 模板编辑对话框 -->
<div v-if="templateDialog.visible" class="my-mask" @click.self="templateDialog.visible = false">
  <div class="my-dialog" style="width:700px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">{{ templateDialog.id ? '编辑模板' : '新建模板' }}</span>
      <span class="my-dialog-close" @click="templateDialog.visible = false">✕</span>
    </div>
    <div class="my-dialog-body">
      <el-form label-width="100px">
        <el-form-item label="模板名称"><el-input v-model="templateDialog.name"></el-input></el-form-item>
        <el-form-item label="设为默认">
          <el-switch v-model="templateDialog.is_default" :active-value="1" :inactive-value="0"></el-switch>
        </el-form-item>
      </el-form>
      <el-divider content-position="left">列映射配置</el-divider>
      <p style="color: #909399; margin-bottom: 12px">配置 Excel 列名与系统字段的对应关系</p>
      <el-table :data="templateDialog.columns" border empty-text=" ">
        <el-table-column label="系统字段" width="120">
          <template #default="{ row }">{{ row.label }}</template>
        </el-table-column>
        <el-table-column label="Excel列名">
          <template #default="{ row }"><el-input v-model="row.excelLabel" size="small"></el-input></template>
        </el-table-column>
        <el-table-column label="必填" width="80">
          <template #default="{ row }"><el-switch v-model="row.required" size="small"></el-switch></template>
        </el-table-column>
      </el-table>
    </div>
    <div class="my-dialog-footer">
      <el-button @click="templateDialog.visible = false">取消</el-button>
      <el-button type="primary" @click="saveTemplate">保存</el-button>
    </div>
  </div>
</div>

<!-- 标签详情对话框 -->
<div v-if="labelDetail.visible" class="my-mask" @click.self="labelDetail.visible = false">
  <div class="my-dialog" style="width:600px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">箱唛标签详情</span>
      <span class="my-dialog-close" @click="labelDetail.visible = false">✕</span>
    </div>
    <div class="my-dialog-body">
      <div v-if="labelDetail.data">
        <el-descriptions :column="2" border>
          <el-descriptions-item label="订单号">{{ labelDetail.data.order_no }}</el-descriptions-item>
          <el-descriptions-item label="订单名称">{{ labelDetail.data.order_name }}</el-descriptions-item>
          <el-descriptions-item label="客户">{{ labelDetail.data.customer }}</el-descriptions-item>
          <el-descriptions-item label="区域">{{ labelDetail.data.area }}</el-descriptions-item>
          <el-descriptions-item label="捆号">{{ labelDetail.data.bundle_no }}</el-descriptions-item>
          <el-descriptions-item label="板件数">{{ labelDetail.data.panel_count }}</el-descriptions-item>
          <el-descriptions-item label="捆尺寸">{{ labelDetail.data.length }}×{{ labelDetail.data.width }}×{{ labelDetail.data.height }}mm</el-descriptions-item>
          <el-descriptions-item label="纸皮尺寸">{{ labelDetail.data.cardboard_length }}×{{ labelDetail.data.cardboard_width }}mm</el-descriptions-item>
        </el-descriptions>
        <div style="margin-top: 16px">
          <div style="font-weight:600; margin-bottom:8px">板件清单:</div>
          <el-table :data="labelDetail.data.panels" border size="small" empty-text=" ">
            <el-table-column label="区域" width="90">
              <template #default="{ row }">{{ row.area || '' }}</template>
            </el-table-column>
            <el-table-column prop="panel_name" label="名称" width="120"></el-table-column>
            <el-table-column label="尺寸" width="140">
              <template #default="{ row }">{{ row.length }}×{{ row.width }}×{{ row.thickness }}</template>
            </el-table-column>
            <el-table-column prop="quantity" label="数量" width="60"></el-table-column>
            <el-table-column prop="barcode" label="条形码"></el-table-column>
          </el-table>
        </div>
      </div>
    </div>
    <div class="my-dialog-footer">
      <el-button type="primary" @click="labelDetail.visible = false">关闭</el-button>
    </div>
  </div>
</div>

<!-- 管理密码弹窗 -->
<div v-if="pwdDialog.visible" class="my-mask">
  <div class="my-dialog" style="width:420px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">{{ pwdDialog.mode === 'setup' ? '🔐 设置管理密码' : '🔐 需要管理密码' }}</span>
      <span class="my-dialog-close" @click="cancelPwdDialog">✕</span>
    </div>
    <div class="my-dialog-body">
      <div style="margin-bottom:12px;color:#606266;font-size:14px">{{ pwdDialog.message }}</div>
      <el-form label-width="90px">
        <template v-if="pwdDialog.mode === 'setup'">
          <el-form-item label="设置密码"><el-input v-model="pwdDialog.password" type="password" show-password placeholder="至少4位"></el-input></el-form-item>
          <el-form-item label="确认密码"><el-input v-model="pwdDialog.password2" type="password" show-password @keyup.enter="confirmPwdDialog"></el-input></el-form-item>
        </template>
        <el-form-item v-else label="管理密码"><el-input v-model="pwdDialog.password" type="password" show-password @keyup.enter="confirmPwdDialog"></el-input></el-form-item>
      </el-form>
      <div v-if="pwdDialog.wrong" style="color:#f56c6c;font-size:12px">密码不正确，请重试</div>
    </div>
    <div class="my-dialog-footer">
      <el-button @click="cancelPwdDialog">取消</el-button>
      <el-button type="primary" @click="confirmPwdDialog">{{ pwdDialog.mode === 'setup' ? '设置并继续' : '确定' }}</el-button>
    </div>
  </div>
</div>

<!-- 回收站弹窗 -->
<div v-if="recycleDialog.visible" class="my-mask" @click.self="recycleDialog.visible = false">
  <div class="my-dialog" style="width:680px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">🗑 回收站</span>
      <span class="my-dialog-close" @click="recycleDialog.visible = false">✕</span>
    </div>
    <div class="my-dialog-body">
      <el-alert type="info" :closable="false" style="margin-bottom:12px" title="删除的订单在回收站保留30天，可随时恢复；超过30天自动清除。彻底删除需管理密码。"></el-alert>
      <el-table :data="recycleList" border size="small" empty-text="回收站为空">
        <el-table-column type="index" label="序号" width="55"></el-table-column>
        <el-table-column prop="order_no" label="订单号" width="120"></el-table-column>
        <el-table-column prop="order_name" label="订单名称" min-width="140"></el-table-column>
        <el-table-column label="板件数" width="70">
          <template #default="{ row }">{{ row.data && row.data.panels ? row.data.panels.length : 0 }}</template>
        </el-table-column>
        <el-table-column label="删除时间" width="160">
          <template #default="{ row }">{{ formatDate(row.deleted_at) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="150">
          <template #default="{ row }">
            <el-button size="small" type="primary" link @click="restoreRecycleRow(row)">恢复</el-button>
            <el-button size="small" type="danger" link @click="purgeRecycleRow(row)">彻底删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>
    <div class="my-dialog-footer">
      <el-button @click="recycleDialog.visible = false">关闭</el-button>
    </div>
  </div>
</div>

<!-- 通用确认框 -->
<div v-if="confirmState.visible" class="my-mask">
  <div class="my-dialog" style="width:400px">
    <div class="my-dialog-header">
      <span class="my-dialog-title">{{ confirmState.title }}</span>
      <span class="my-dialog-close" @click="confirmResolve(false)">✕</span>
    </div>
    <div class="my-dialog-body" style="font-size: 14px; color: #606266; line-height: 1.6">{{ confirmState.message }}</div>
    <div class="my-dialog-footer">
      <el-button @click="confirmResolve(false)">取消</el-button>
      <el-button type="primary" @click="confirmResolve(true)">确定</el-button>
    </div>
  </div>
</div>

<!-- 消息提示 -->
<div class="my-toast-wrap">
  <div v-for="t in toasts" :key="t.id" :class="['my-toast', 'my-toast-' + t.type]">{{ t.message }}</div>
</div>
`;
