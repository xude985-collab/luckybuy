export function supplierProduct(sku='67778771',price=217.25){return {
 provider:'saleyee',sku,spu:'TESTSPU',productId:Number(sku),name:'赛盈隔离商品 '+sku,nameEn:'Supplier product '+sku,
 sourceUrl:`https://www.saleyee.com/item/${sku}.html?warehouseId=123`,currency:'USD',warehouseId:123,country:'US',referencePrice:price,stock:20,logisticsProductId:7,
 categories:[{name:'家居和家具'},{name:'餐厅家具'},{name:'餐桌椅套装'}],gallery:Array.from({length:33},(_,i)=>({type:'image',url:`https://img-accelerate.saleyee.cn/test/${sku}/${i}.jpg`})),
 description:'完整说明\n'+('说明'.repeat(1200)),packages:[],fetchedAt:new Date().toISOString(),
 sourceData:{Id:Number(sku),Sku:sku,GoodsLength:120,MinQty:1,ProductDetailRegionLogisticsProductList:[{WarehouseCountryCode:'US',CurrencyCode:'USD',WarehouseId:123,StockQty:20,ProductDetailLogisticsProductList:[{LogisticsProductId:7,LogisticsProductName:'Standard Shipping',Price_d:price,DiscountPrice_d:price}]}]}
};}
