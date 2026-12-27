# 亚马逊商品替换要求（2026-12-26）

用户提供的选品截图作为重点方向；截图中的估价和市场数据不作为已核实商品资料。

| 网站品类 | 数量 | 重点方向 |
| --- | ---: | --- |
| 通讯数码 | 100 | 手机、相机、Bose/Sony等降噪耳机、便携投影仪、电子阅读器 |
| 智能产品 | 100 | Apple Watch/Garmin等智能手表、无人机、智能家居设备 |
| 家用电器 | 100 | 自动集尘扫地机器人、智能厨房电器、清洁及空气处理电器 |
| 高端化妆品 | 100 | 高端护肤及香氛；重点纳入美容仪、脱毛仪、吹风机、按摩及助眠设备 |
| 宠物用品 | 100 | 自动猫砂盆、喂食器、宠物清洁护理及高品质宠物用品 |
| 户外旅游 | 100 | 高端帐篷/天幕、骑行台、水上运动装备、折叠跑步机及智能健身设备 |

- 美国站、新品、当前实际美元售价严格高于120美元；优先200美元以上的重点产品。
- 不使用图片中的估价、划线价、月供、搜索摘要或其他币种推算值作为入库售价。
- ASIN全目录唯一，链接和选中规格ASIN一致。保留品牌、型号、图片、规格、描述、原始报价及其来源和核实时间。
- 每份1美元，总份数按参考价×1.2四舍五入（2026-12-27用户更新）；免费份数按总份数×5%四舍五入。原有付费/免费金币使用规则不变。
- 缺货或库存尚不能确认的商品不可购买，并沿用网站的缺货置后规则。
- 示例型号需核实当前美国站新品是否在售，不能因截图提及就默认有货，也不将仅支架/配件的商品冒充整机。

## 批量导入

`scripts/import-amazon-catalog.mjs`接受授权数据导出的JSON数组、含products数组的JSON对象或NDJSON（可gzip压缩）。
先离线校验完整600款，再连接数据库。`--apply`在同一个事务内写入分类、商品和导入审计；任何失败整体回滚。
不覆盖未清理商品，也不覆盖与历史归档冲突的ASIN。没有对应24小时内报价、图片或规格的记录不能导入。

数据行字段：`provider: amazon`、`marketplace: US`、`currency: USD`、`asin`、`category`（表中名称或am_分类key）、`name`、`description`、`sourceUrl`（https://www.amazon.com/dp/ASIN）、`referencePrice`、`availability`（in_stock/out_of_stock/unknown）、`gallery`、`specs`（k/v）、`priceEvidence`。

`priceEvidence`包含`source`（amazon-creators-api/authorized-catalog-api/amazon-product-page）、`providerName`、`asin`、`selectedAsin`、`currency: USD`、`amount`、`offerType: current-buy-price`、`condition: new`、`observedAt`。这些字段应从真实数据来源转换，不能手工标记未核实资料为已核实。

亚马逊官方目录入口：[Creators API文档](https://affiliate-program.amazon.com/creatorsapi/docs/)，需要对应美国站账户的有效访问权限。
