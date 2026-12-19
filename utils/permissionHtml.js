const core=require('../public/javascripts/permission-core');
const view=require('../public/javascripts/permission-view-core');
const policies=require('../services/permissionPolicy.service');
const {typeForKey}=require('./permissionData');
const voids=new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
function parse(html){
  const root={tag:'root',children:[],open:'',close:''},stack=[root];
  const tokens=String(html).match(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->|<![^>]*>|<\/?[a-zA-Z][^>]*>|[^<]+|</gi)||[];
  for(const token of tokens){
    if(/^<\//.test(token)){const tag=(token.match(/^<\/([\w-]+)/)||[])[1]?.toLowerCase();let at=stack.length-1;while(at>0&&stack[at].tag!==tag)at--;if(at>0){stack[at].close=token;stack.length=at;}else stack.at(-1).children.push({raw:token});continue;}
    const match=token.match(/^<([a-zA-Z][\w-]*)\b/);
    if(!match||/^<(script|style)\b/i.test(token)){stack.at(-1).children.push({raw:token});continue;}
    const node={tag:match[1].toLowerCase(),open:token,close:'',children:[],parent:stack.at(-1),hidden:false};
    stack.at(-1).children.push(node);if(!voids.has(node.tag)&&!token.endsWith('/>'))stack.push(node);
  }
  return root;
}
function attr(node,name){const m=node.open&&node.open.match(new RegExp('\\s'+name+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))','i'));return m?(m[1]??m[2]??m[3]):'';}
function content(node){if(node.raw)return /^</.test(node.raw)?'':node.raw;return (node.children||[]).map(content).join(' ').replace(/&nbsp;|&#160;/g,' ').trim();}
function ancestor(node,tag){let n=node.parent;while(n){if(n.tag===tag)return n;n=n.parent;}return null;}
function walk(node,fn){for(const c of node.children||[]){if(c.tag){fn(c);walk(c,fn);}}}
function disablePrices(node){if(['input','select','textarea'].includes(node.tag))node.disabled=true;walk(node,child=>{if(['input','select','textarea'].includes(child.tag))child.disabled=true;});}
function serialize(node){if(node.raw!==undefined)return node.raw;let open=node.open;if(node.disabled&&open)open=open.replace(/>$/,' disabled>');if(node.hidden&&open){
    if(/\sstyle\s*=/.test(open))open=open.replace(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i,(_,a,b)=>' style="'+(a||b||'').replace(/display\s*:[^;]+;?/gi,'')+';display:none!important"');
    else open=open.replace(/>$/, ' style="display:none!important">');
    open=open.replace(/>$/, ' hidden data-permission-hidden="1">');
  }return open+(node.children||[]).map(serialize).join('')+(node.close||'');}
function filter(html,user,p={}){
  if(!user||user.vai_tro==='super_admin')return html;
  const root=parse(html),context=p.price||'mixed',prices=core.effectivePrices(user),keys=new Set(core.permissions(user));
  const allowedAction=a=>a==='save'?keys.has(p.module+'.create')||keys.has(p.module+'.update'):a==='import'?keys.has(p.module+'.create')&&policies.priceAllowed(user,context):a==='export'?keys.has(p.module+'.view')&&policies.priceAllowed(user,context):keys.has(p.module+'.view')&&keys.has(p.module+'.'+a);
  walk(root,node=>{
    const fieldType=['input','select','textarea'].includes(node.tag)?typeForKey(attr(node,'name'),context):null;if(fieldType&&!view.priceAllowed(prices,fieldType)){node.hidden=true;node.disabled=true;}
    const priceRequired=attr(node,'data-price-permission');if(priceRequired&&!view.priceAllowed(prices,priceRequired)){node.hidden=true;disablePrices(node);}
    const required=attr(node,'data-permission');if(required&&!core.can(user,required))node.hidden=true;
    if(node.tag==='a'){
      const href=attr(node,'href').replace(/&amp;/g,'&');
      if(href.startsWith('/phan-quyen-tai-khoan')||href.startsWith('/system/'))node.hidden=true;
      else if(href.startsWith('/')&&!href.startsWith('//')){const path=href.split('?')[0].split('#')[0],target=policies.policy('GET',path);if(target&&!policies.allowed(user,target))node.hidden=true;}
    }
    if(node.tag==='form'){
      const method=(attr(node,'method')||'GET').toUpperCase(),path=attr(node,'action').split('?')[0],target=path?policies.policy(method,path):null;
      if(target&&!policies.allowed(user,target))node.hidden=true;
    }
    if(['button','a','input'].includes(node.tag)){
      const price=view.priceType(content(node),context);if(price&&!view.priceAllowed(prices,price))node.hidden=true;
      const dataAction=attr(node,'data-permission-action');let action=dataAction||(required?null:view.action(content(node)||attr(node,'value')||attr(node,'title')||attr(node,'aria-label')));
      const form=ancestor(node,'form'),target=form&&policies.policy((attr(form,'method')||'GET').toUpperCase(),attr(form,'action').split('?')[0]);
      if(action==='save'&&target)action=null;
      if(action&&!allowedAction(action))node.hidden=true;
    }
    if(['label','span','div','section'].includes(node.tag)){
      const cls=attr(node,'class'),isField=node.tag==='label'||/(?:^|\s)(?:summary-line|summary-card|classification-stats|classification-summary|kv-form-group|item|stat-card|metric-card|pc-field|total-line)(?:\s|$)/.test(cls);
      if(isField){const type=view.priceType(content(node),context);if(type&&!view.priceAllowed(prices,type)){node.hidden=true;disablePrices(node);}}
    }
  });
  walk(root,table=>{
    if(table.tag!=='table')return;
    const rows=[];walk(table,tr=>{if(tr.tag==='tr'&&ancestor(tr,'table')===table)rows.push(tr);});
    const hidden=new Set(),cells=rows.map(row=>row.children.filter(n=>['td','th'].includes(n.tag)));
    const layout=view.tableLayout(cells.map(row=>row.map(cell=>({colSpan:attr(cell,'colspan'),rowSpan:attr(cell,'rowspan')}))));
    cells.forEach((row,r)=>row.forEach((cell,c)=>{const {column,span}=layout[r][c];if(cell.tag==='th'){const type=attr(cell,'data-price-permission')||view.priceType(content(cell),context);if(type&&!view.priceAllowed(prices,type))for(let i=0;i<span;i++)hidden.add(column+i);}}));
    cells.forEach((row,r)=>row.forEach((cell,c)=>{const {column,span}=layout[r][c];if(Array.from({length:span},(_,i)=>column+i).every(index=>hidden.has(index))){cell.hidden=true;disablePrices(cell);}}));
  });
  return serialize(root);
}
module.exports={filter,parse,content};
