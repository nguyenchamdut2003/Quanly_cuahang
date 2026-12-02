const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const mongoose = require('mongoose');
const authPolicy = require('../../middlewares/auth.middleware');
const historyPolicy = require('../../middlewares/storeHistory.middleware');

// Execute real middleware registrations and auth controller with allowlisted
// in-memory collaborators only. No app/env/Passport provider or DB bootstrap.
const root = path.resolve(__dirname, '../..');
const id = number => String(number).padStart(24, '0');
const stores = [
    { _id: id(1), ma_cua_hang: 'CH_A', ten_cua_hang: 'Cửa hàng A', trang_thai: 'active' },
    { _id: id(2), ma_cua_hang: 'CH_B', ten_cua_hang: 'Cửa hàng B', trang_thai: 'active' },
    { _id: id(3), ma_cua_hang: 'CH_C', ten_cua_hang: 'Lịch sử C', trang_thai: 'inactive' },
    { _id: id(4), ma_cua_hang: 'CH_D', ten_cua_hang: 'Đã xóa D', trang_thai: 'active', deleted_at: new Date() }
];
const ref = value => String(value && value._id || value || '');
function matches(row, filter) {
    return Object.entries(filter).every(([key, expected]) => {
        if (key === '$or') return expected.some(branch => matches(row, branch));
        if (expected && typeof expected === 'object' && !expected._bsontype) {
            if (Object.hasOwn(expected, '$exists')) return Object.hasOwn(row, key) === expected.$exists;
            if (Object.hasOwn(expected, '$ne')) return ref(row[key]) !== ref(expected.$ne);
            if (Object.hasOwn(expected, '$in')) return expected.$in.some(value => ref(row[key]) === ref(value));
        }
        return expected == null ? row[key] == null : ref(row[key]) === ref(expected);
    });
}
function query(value) { return { select() { return this; }, sort() { return this; }, setOptions() { return this; }, async lean() { return value; } }; }
function appFixture(initialStores = stores, { stripDeletedAtFilter = false } = {}) {
    let data = initialStores, reads = [];
    const noop = (_req, _res, next) => next();
    const registrations = [];
    const app = { set() {}, get() {}, use(...args) { registrations.push(args); } };
    const express = Object.assign(() => app, { json: () => noop, urlencoded: () => noop, static: () => noop });
    const CuaHang = {
        find(filter) { reads.push(filter); return query(data.filter(row => matches(row, stripDeletedAtFilter ? { trang_thai: filter.trang_thai } : filter))); },
        findOne(filter) { reads.push(filter); return query(data.find(row => matches(row, filter)) || null); }
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), {
        module, exports: module.exports, __dirname: root, process: { env: {} }, console,
        require(name) {
            if (name === 'dotenv') return { config() {} };
            if (name === 'express') return express;
            if (name === 'path') return path;
            if (name === 'mongoose') return mongoose;
            if (name === 'http-errors') return (status, message) => Object.assign(new Error(message), { status });
            if (['cookie-parser', 'morgan', 'express-session'].includes(name)) return () => noop;
            if (name === './config/passport') return { initialize: () => noop, session: () => noop };
            if (name === './models/kiot.model') return { CuaHang };
            if (name === './utils/dbWriteLogger') return { dbWriteRequestContext: noop };
            if (name === './utils/performance.util') return { isPerformanceEnabled: () => false };
            if (name === './middlewares/storeHistory.middleware') return historyPolicy;
            if (name.startsWith('./routes/')) return noop;
            throw new Error('Unexpected app dependency ' + name);
        }
    }, { filename: 'app.js' });
    const handlers = registrations.flat().filter(item => typeof item === 'function');
    const header = handlers.find(handler => handler.toString().includes('res.locals.currentStore = null'));
    assert.ok(header, 'Real Header context middleware must be registered');
    return { header, history: historyPolicy.createStoreHistoryMiddleware(CuaHang), CuaHang, reads,
        setStores(value) { data = value; } };
}
function response() {
    return { locals: {}, code: 200, body: null, location: '', status(code) { this.code = code; return this; },
        json(value) { this.body = value; return this; }, send(value) { this.body = value; return this; },
        redirect(value) { this.location = value; return this; } };
}
async function invoke(handler, req, res = response()) {
    let nextCalls = 0;
    await handler(req, res, error => { if (error) throw error; nextCalls++; });
    return { req, res, nextCalls };
}
const user = (extra = {}) => ({ _id: id(90), vai_tro: 'admin', trang_thai: 'active', cua_hang_id: id(1), ...extra });
function request(extra = {}) {
    return { path: '/so-quy', method: 'GET', originalUrl: '/so-quy', user: user(), session: {},
        get(name) { return String(this.headers && this.headers[String(name).toLowerCase()] || ''); }, ...extra };
}
function assertCanonical(result, expected) {
    assert.equal(ref(result.res.locals.currentStore), expected);
    assert.equal(ref(result.req.currentStore), expected, 'Controllers receive the exact validated Header store context');
    assert.equal(result.req.currentStore, result.res.locals.currentStore);
    if (expected) {
        assert.equal(ref(result.req.user.cua_hang_id), expected);
        assert.equal(ref(result.req.session.cua_hang_id), expected);
    }
}
function authFixture(CuaHang) {
    const updates = [];
    let loginUser = user({ cua_hang_id: id(2) });
    const NguoiDung = { async findByIdAndUpdate(userId, changes) { updates.push({ userId, changes }); return null; } };
    const passport = { authenticate(_strategy, callback) { return (req, res, next) => callback(null, loginUser, {}); } };
    const dependencies = {
        bcrypt: {}, mongoose, '../config/passport': passport, '../models/kiot.model': { CuaHang, NguoiDung },
        '../services/superAdmin.service': { isSuperAdminLogin: () => false }
    };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'controllers/auth.controller.js'), 'utf8'), {
        module, exports: module.exports, console,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected auth dependency ' + name); return dependencies[name]; }
    }, { filename: 'controllers/auth.controller.js' });
    return { controller: module.exports, updates, setLoginUser(value) { loginUser = value; } };
}
function storeScopeFixture(CuaHang) {
    const module = { exports: {} };
    const dependencies = { mongoose, '../models/kiot.model': { CuaHang } };
    vm.runInNewContext(fs.readFileSync(path.join(root, 'utils/storeScope.js'), 'utf8'), {
        module, exports: module.exports,
        require(name) { assert(Object.hasOwn(dependencies, name), 'Unexpected store scope dependency ' + name); return dependencies[name]; }
    }, { filename: 'utils/storeScope.js' });
    return module.exports;
}

async function main() {
    const f = appFixture(); let checks = 0;
    let result = await invoke(f.header, request({ user: user({ cua_hang_id: id(1) }), session: { cua_hang_id: id(2) } }));
    assertCanonical(result, id(2)); checks++;
    result = await invoke(f.header, request({ user: user({ cua_hang_id: null }), session: { cua_hang_id: { _id: id(2) } } }));
    assertCanonical(result, id(2)); checks++;
    result = await invoke(f.header, request({ user: user({ cua_hang_id: { _id: id(2) } }), session: {} }));
    assertCanonical(result, id(2)); checks++;
    for (const selected of [id(3), id(4), id(999), 'bad-store']) {
        result = await invoke(f.header, request({ user: user(), session: { cua_hang_id: selected } }));
        assertCanonical(result, ''); assert.equal(result.req.session.cua_hang_id, undefined); checks++;
    }
    for (const selected of [id(3), id(4), id(999)]) {
        result = await invoke(f.header, request({ user: user({ cua_hang_id: selected }), session: {} }));
        assertCanonical(result, ''); assert.equal(result.req.session.cua_hang_id, undefined); checks++;
    }
    const strictQueryFixture = appFixture(stores, { stripDeletedAtFilter: true });
    result = await invoke(strictQueryFixture.header, request({ user: user({ cua_hang_id: id(4) }), session: { cua_hang_id: id(4) } }));
    assertCanonical(result, ''); assert.equal(result.req.session.cua_hang_id, undefined); checks++;
    const beforeGuest = f.reads.length;
    result = await invoke(f.header, request({ user: null, session: {} }));
    assertCanonical(result, ''); assert.equal(f.reads.length, beforeGuest); checks++;
    for (const path of ['/so-quy', '/so-quy/export.csv', '/api/so-quy/active']) {
        result = await invoke(f.header, request({ path, user: user({ cua_hang_id: null }), session: {} }));
        assertCanonical(result, ''); assert.equal(result.req.session.cua_hang_id, undefined); checks++;
    }
    result = await invoke(f.header, request({ path: '/nhap-hang', user: user({ cua_hang_id: null }), session: {} }));
    assertCanonical(result, id(1)); checks++;
    result = await invoke(f.header, request({ method: 'POST', path: '/so-quy/add', session: { cua_hang_id: id(3) } }));
    assert.equal(result.res.code, 409); assert.equal(result.res.body.code, 'STORE_UNAVAILABLE'); assert.equal(result.nextCalls, 0); checks++;

    for (const path of ['/so-quy', '/so-quy/export.csv', '/so-quy/' + id(40) + '/in-phieu']) {
        const req = request({ path, user: user({ vai_tro: 'super_admin' }), session: { history_cua_hang_id: id(3), cua_hang_id: id(3) } });
        const history = await invoke(f.history, req); assert.equal(history.nextCalls, 1); assert.equal(req.storeHistory, true);
        result = await invoke(f.header, req, history.res); assertCanonical(result, id(3)); checks++;
    }
    result = await invoke(f.history, request({ method: 'POST', path: '/so-quy/add', user: user({ vai_tro: 'super_admin' }), session: { history_cua_hang_id: id(3) } }));
    assert.equal(result.res.code, 403); assert.equal(result.res.body.code, 'STORE_HISTORY_READ_ONLY'); assert.equal(result.nextCalls, 0); checks++;
    let req = request({ user: user(), session: { history_cua_hang_id: id(3), cua_hang_id: id(3) } });
    await invoke(f.history, req); assert.equal(req.storeHistory, undefined); assert.equal(req.session.history_cua_hang_id, undefined);
    result = await invoke(f.header, req); assertCanonical(result, ''); checks++;
    req = request({ user: user({ vai_tro: 'super_admin' }), session: { history_cua_hang_id: id(999), cua_hang_id: id(999) } });
    await invoke(f.history, req); assert.equal(req.storeHistory, undefined); assert.equal(req.session.history_cua_hang_id, undefined);
    result = await invoke(f.header, req); assert.notEqual(ref(result.req.currentStore), id(999)); checks++;
    const deletedHistoryFixture = appFixture(stores.map(store => store._id === id(3) ? { ...store, deleted_at: new Date() } : store));
    req = request({ user: user({ vai_tro: 'super_admin' }), session: { history_cua_hang_id: id(3), cua_hang_id: id(3) } });
    const deletedHistory = await invoke(deletedHistoryFixture.history, req);
    await invoke(deletedHistoryFixture.header, req, deletedHistory.res);
    const strictScope = storeScopeFixture(deletedHistoryFixture.CuaHang);
    await assert.rejects(strictScope.resolveCurrentStoreId(req), { code: 'STORE_UNAVAILABLE' });
    assert.equal(req.session.cua_hang_id, undefined); assert.equal(req.session.history_cua_hang_id, undefined); checks++;

    const auth = authFixture(f.CuaHang);
    for (const role of ['admin', 'super_admin']) {
        req = request({ method: 'POST', path: '/auth/current-store', user: user({ vai_tro: role }), body: { cua_hang_id: id(2), returnTo: '/so-quy' }, session: { cua_hang_id: id(1) }, isAuthenticated: () => true });
        result = await invoke(auth.controller.postCurrentStore, req);
        assert.equal(result.res.location, '/so-quy'); assert.equal(req.session.cua_hang_id, id(2)); assert.equal(ref(req.user.cua_hang_id), id(2));
        assert.equal(auth.updates.at(-1).changes.cua_hang_id, id(2));
        result = await invoke(f.header, request({ user: user({ cua_hang_id: id(1), vai_tro: role }), session: req.session }));
        assertCanonical(result, id(2)); checks++;
    }
    const beforeRejected = auth.updates.length;
    for (const [account, target] of [[user({ vai_tro: 'quan_ly' }), id(2)], [user({ trang_thai: 'inactive' }), id(2)],
        [user(), id(3)], [user(), id(4)], [user(), id(999)], [user(), 'bad']]) {
        result = await invoke(auth.controller.postCurrentStore, request({ method: 'POST', path: '/auth/current-store', user: account, session: {}, body: { cua_hang_id: target }, isAuthenticated: () => true }));
        assert.notEqual(result.req.session.cua_hang_id, target); checks++;
    }
    assert.equal(auth.updates.length, beforeRejected, 'Unauthorized/inactive/deleted selections must not update the account');
    for (const role of ['quan_ly', 'nhan_vien', 'user']) {
        result = await invoke(authPolicy.isAuthenticated, request({ user: user({ vai_tro: role }), headers: { accept: 'application/json' }, isAuthenticated: () => true }));
        assert.equal(result.res.code, 403); assert.equal(result.nextCalls, 0); checks++;
    }
    req = request({ method: 'POST', path: '/login', body: { email: 'fixture@example.test', password: 'fixture', returnUrl: '/so-quy' }, query: {}, user: null });
    req.session = { cua_hang_id: id(1), history_cua_hang_id: id(3), regenerate(callback) { req.session = {}; callback(); } };
    req.login = (value, callback) => { req.user = value; callback(); };
    let complete;
    const completed = new Promise(resolve => { complete = resolve; });
    const res = response(); res.redirect = location => { res.location = location; complete(); return res; };
    await auth.controller.postLogin(req, res, error => { throw error; }); await completed;
    assert.equal(res.location, '/so-quy'); assert.equal(req.session.history_cua_hang_id, undefined); assert.equal(req.session.cua_hang_id, id(2));
    result = await invoke(f.header, req); assertCanonical(result, id(2)); checks++;
    f.setStores(stores.filter(row => row._id !== id(2)));
    result = await invoke(f.header, request({ user: user({ cua_hang_id: id(2) }), session: { cua_hang_id: id(2) } }));
    assertCanonical(result, ''); assert.equal(result.req.session.cua_hang_id, undefined); checks++;
    console.log(`PASS ${checks} Header/auth/history store-context scenarios: canonical session-first choice, strict cashbook no-fallback, account relogin, role policy, deleted/inactive cleanup and read-only historical stores; memory models only.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
