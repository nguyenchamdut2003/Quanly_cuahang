'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
function walk(dir) { return fs.readdirSync(path.join(root,dir),{withFileTypes:true}).flatMap(entry => entry.isDirectory() ? walk(path.join(dir,entry.name)) : [path.join(dir,entry.name)]); }
const views = walk('views').filter(file=>file.endsWith('.ejs'));
const publicFiles = walk('public').filter(file=>/\.(css|js)$/.test(file));
const partial = read('views/partials/ui-styles.ejs');
const renderStyles = already => ejs.render(partial,{typographyAlreadyLoaded:already});
const count = (text,part) => text.split(part).length - 1;

test('shared styles include typography and form controls together, before list layout',()=>{
  const html = renderStyles(false);
  for(const name of ['typography.css','form-standard.css','list-layout.css']) assert.equal(count(html,'/stylesheets/'+name),1);
  assert.ok(html.indexOf('typography.css')<html.indexOf('form-standard.css'));
  assert.ok(html.indexOf('form-standard.css')<html.indexOf('list-layout.css'));
  assert.doesNotMatch(renderStyles(true), /(?:typography|form-standard)\.css/);
});
test('every full page using the shared style partial has one copy of each common form and typography stylesheet',()=>{
  for(const file of views){
    const source=read(file);
    const matches=[...source.matchAll(/include\s*\(\s*['"][^'"]*partials\/ui-styles['"]\s*,\s*\{\s*typographyAlreadyLoaded:\s*(true|false)\s*\}\s*\)/g)];
    if(!matches.length) continue;
    assert.equal(matches.length,1,file);
    const already=matches[0][1]==='true';
    const rendered=source.replace(matches[0][0],renderStyles(already));
    for(const name of ['typography.css','form-standard.css']) assert.equal(count(rendered,'/stylesheets/'+name),1,file+': '+name);
  }
});
test('literal local stylesheet and JavaScript references resolve to existing assets',()=>{
  const missing=[];
  for(const file of [...views,...publicFiles]) for(const match of read(file).matchAll(/["'`](\/(?:stylesheets|javascripts|js)\/[^"'`\s<>?]+\.(?:css|js))(?=["'`?])/g)){
    if(!/[$%]/.test(match[1]) && !fs.existsSync(path.join(root,'public',match[1]))) missing.push(file+': '+match[1]);
  }
  assert.deepEqual(missing,[]);
});
test('all EJS templates compile',()=>{
  for(const file of views) assert.doesNotThrow(()=>ejs.compile(read(file),{filename:path.join(root,file)}),file);
});
test('ledger preview renders empty and populated tables without dropping data rows',()=>{
  const file='views/bao-cao/mau/ledger-dnsn.ejs';
  const render=detailRows=>ejs.render(read(file),{ledgerData:{detailRows},standalone:false,mau:'S2a'});
  assert.match(render([]),/Chưa có phát sinh/);
  const html=render([{so_hieu:'TEST-123',doanh_thu:1000}]);
  assert.match(html,/TEST-123/);
  assert.doesNotMatch(html,/Chưa có phát sinh/);
});
