(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.KVPermissionView=factory();})(typeof window!=='undefined'?window:this,function(){
  function text(value){return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d').replace(/Đ/g,'D').toLowerCase().replace(/\s+/g,' ').trim();}
  function priceType(value,context){
    const s=text(value).replace(/[_-]/g,' ');
    if(/^(gia tri thuoc tinh|thuoc tinh|ten thuoc tinh)\s*\*?$/.test(s))return null;
    if(/gia von|gia tri ton|loi nhuan|lai lo|loi lo|profit|cost/.test(s))return 'cost';
    if(/gia nhap|don gia nhap|purchase price/.test(s))return 'purchase';
    if(/gia ban|don gia ban|retail|sale price/.test(s))return 'sale';
    if(/don gia|thanh tien|tong tien|tong cong|tong theo lo|gia tri|so tien|tien mat|chuyen khoan|con no|no nha cung cap|da tra|can tra|phai tra|da thanh toan|da thu|can thu|so du|thu nhap|tien luong|muc luong|tong luong|^luong$|doanh thu|chiet khau|giam gia|phi giao hang|phi van chuyen|phi khac|^cod$|gia binh quan|thiet lap gia|gia tri nhap|gia tri xuat|price|amount|balance/.test(s))return context||'mixed';
    return null;
  }
  // The purchase form has one price switch for all its amounts and totals.
  function priceAllowed(prices){return prices.includes('purchase');}
  function tableLayout(rows){
    const occupied=[];
    return rows.map(function(cells,rowIndex){let column=0;return cells.map(function(cell){while((occupied[column]||0)>rowIndex)column++;const span=Math.max(1,Number(cell.colSpan)||1),height=Math.max(1,Number(cell.rowSpan)||1),start=column;for(let i=0;i<span;i++)occupied[column+i]=rowIndex+height;column+=span;return {column:start,span:span};});});
  }
  return {text:text,priceType:priceType,priceAllowed:priceAllowed,tableLayout:tableLayout};
});
