(function () {
    'use strict';
    const modal = document.getElementById('vehicleCustomersModal');
    if (!modal) return;
    const body = modal.querySelector('[data-vehicle-customers-body]');
    const search = modal.querySelector('[data-customer-search]');
    const selectAll = modal.querySelector('[data-customer-select-all]');
    const assignButton = modal.querySelector('[data-customer-assign]');
    const error = modal.querySelector('[data-customer-modal-error]');
    const panelData = new WeakMap();
    const pendingPanels = new WeakMap();
    let state = null;
    const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();

    async function request(url, payload) {
        const response = await fetch(url, payload ? {
            method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload)
        } : { headers: { Accept: 'application/json' } });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result?.success) throw new Error(result?.message || 'Không tải hoặc lưu được khách hàng. Vui lòng thử lại.');
        return result.data;
    }
    const listUrl = (panel, unassigned) => '/doi-tac-giao-hang/' + panel.dataset.customerPartner + '/vehicles/' + panel.dataset.customerVehicle + '/customers' + (unassigned ? '?unassigned=1' : '');
    const saveUrl = panel => '/doi-tac-giao-hang/' + panel.dataset.customerPartner + '/vehicles/customers/save';
    function notify(text, icon) { window.KvToast?.show({ text, icon }); }
    function message(target, text, columns) {
        const row = document.createElement('tr');
        const cell = row.insertCell();
        cell.colSpan = columns; cell.className = 'detail-empty'; cell.textContent = text;
        target.replaceChildren(row);
        return cell;
    }
    function render(target, rows, selectable, canAssign) {
        target.replaceChildren();
        for (const customer of rows) {
            const row = document.createElement('tr');
            row.dataset.customerId = String(customer._id);
            row.dataset.keyword = normalize([customer.ma_khach_hang, customer.ten_khach_hang, customer.sdt].join(' '));
            if (selectable) {
                const cell = row.insertCell(); cell.className = 'check-cell';
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox'; checkbox.dataset.selectCustomer = ''; checkbox.value = String(customer._id);
                checkbox.setAttribute('aria-label', 'Chọn ' + customer.ten_khach_hang);
                checkbox.disabled = !canAssign;
                cell.append(checkbox);
            }
            const code = document.createElement('a');
            code.className = 'kv-table-code'; code.href = '/khach-hang/' + encodeURIComponent(customer._id);
            code.textContent = customer.ma_khach_hang || '';
            row.insertCell().append(code);
            row.insertCell().textContent = customer.ten_khach_hang || '';
            row.insertCell().textContent = customer.sdt || '';
            const count = row.insertCell(); count.className = 'num'; count.textContent = Number(customer.so_don_cho_van_chuyen || 0).toLocaleString('vi-VN');
            const label = document.createElement('label'); label.className = 'kv-toggle';
            label.title = 'Ưu tiên ' + customer.ten_khach_hang + ' cho xe này';
            const toggle = document.createElement('input'); toggle.type = 'checkbox'; toggle.setAttribute('role', 'switch');
            toggle.dataset.customerPriority = ''; toggle.checked = customer.uu_tien === true; toggle.disabled = !canAssign;
            toggle.setAttribute('aria-label', label.title);
            const track = document.createElement('span'); track.className = 'kv-toggle-track'; track.setAttribute('aria-hidden', 'true');
            label.append(toggle, track); row.insertCell().append(label);
            target.append(row);
        }
        if (!rows.length) message(target, selectable ? 'Không còn khách hàng chưa được gán cho xe này.' : 'Chưa có khách hàng liên kết với xe.', selectable ? 6 : 5);
    }
    async function loadPanel(panel, force) {
        if (pendingPanels.has(panel)) {
            await pendingPanels.get(panel);
            if (force) return loadPanel(panel, true);
            return;
        }
        if (!force && panelData.has(panel)) return;
        const target = panel.querySelector('[data-vehicle-customers-body]');
        message(target, 'Đang tải danh sách khách hàng…', 5);
        const task = (async () => {
            try {
                const data = await request(listUrl(panel));
                panelData.set(panel, data);
                render(target, data.customers.filter(customer => customer.assigned), false, data.can_assign);
            } catch (failure) {
                const cell = message(target, failure.message + ' ', 5);
                const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'btn btn-light kv-button-text'; retry.textContent = 'Thử lại';
                retry.addEventListener('click', () => loadPanel(panel, true)); cell.append(retry);
            } finally { pendingPanels.delete(panel); }
        })();
        pendingPanels.set(panel, task);
        return task;
    }
    function invalidatePanels() {
        document.querySelectorAll('[data-customer-partner]').forEach(panel => panelData.delete(panel));
    }
    function selectedRows() { return Array.from(body.querySelectorAll('[data-customer-id]')).filter(row => row.querySelector('[data-select-customer]').checked); }
    function syncSelection() {
        const visible = Array.from(body.querySelectorAll('[data-select-customer]')).filter(input => !input.closest('tr').hidden);
        const count = selectedRows().length;
        modal.querySelector('[data-customer-selection-count]').textContent = 'Đã chọn ' + count + ' khách hàng';
        selectAll.checked = visible.length > 0 && visible.every(input => input.checked);
        selectAll.indeterminate = visible.some(input => input.checked) && !selectAll.checked;
        selectAll.disabled = !state?.canAssign || !!state?.busy || !visible.length;
        assignButton.disabled = !state?.canAssign || !!state?.busy || !count;
    }
    function showError(text) { error.textContent = text || ''; error.hidden = !text; }
    function busy(value) {
        if (!state) return;
        state.busy = value;
        modal.setAttribute('aria-busy', String(value));
        modal.querySelectorAll('input, button').forEach(input => { input.disabled = value; });
        if (!value && !state.canAssign) body.querySelectorAll('input').forEach(input => { input.disabled = true; });
        assignButton.textContent = value ? 'Đang xử lý…' : 'Gán';
        syncSelection();
    }
    function close() {
        if (!state || state.busy) return;
        const previous = state; state = null;
        modal.classList.remove('is-visible'); modal.setAttribute('aria-hidden', 'true');
        document.body.style.overflow = previous.overflow;
        previous.opener?.focus();
    }
    async function open(panel) {
        if (state) return;
        const current = { panel, busy: false, canAssign: false, overflow: document.body.style.overflow, opener: document.activeElement };
        state = current;
        search.value = ''; showError('');
        modal.querySelector('#vehicleCustomersContext').textContent = 'Đang tải thông tin xe…';
        message(body, 'Đang tải danh sách khách hàng…', 6); syncSelection();
        document.body.style.overflow = 'hidden'; modal.setAttribute('aria-hidden', 'false'); modal.classList.add('is-visible');
        setTimeout(() => { if (state === current) search.focus(); }, 50);
        try {
            const data = await request(listUrl(panel, true));
            if (state !== current) return;
            current.canAssign = data.can_assign;
            current.vehicleName = [data.vehicle.ma_xe, data.vehicle.bien_so_xe].filter(Boolean).join(' – ');
            modal.querySelector('#vehicleCustomersContext').textContent = 'Xe: ' + current.vehicleName;
            render(body, data.customers, true, current.canAssign);
            if (!current.canAssign) showError('Xe đã ngừng hoạt động.');
            syncSelection();
        } catch (failure) { if (state === current) { message(body, 'Không tải được danh sách khách hàng.', 6); showError(failure.message); } }
    }
    modal.querySelectorAll('[data-customer-modal-close]').forEach(button => button.addEventListener('click', close));
    search.addEventListener('input', () => {
        const keyword = normalize(search.value);
        body.querySelectorAll('[data-customer-id]').forEach(row => { row.hidden = !row.dataset.keyword.includes(keyword); });
        let empty = body.querySelector('[data-search-empty]');
        if (!empty) { empty = document.createElement('tr'); empty.dataset.searchEmpty = ''; const cell = empty.insertCell(); cell.colSpan = 6; cell.className = 'detail-empty'; cell.textContent = 'Không có khách hàng phù hợp.'; body.append(empty); }
        empty.hidden = !keyword || Array.from(body.querySelectorAll('[data-customer-id]')).some(row => !row.hidden);
        syncSelection();
    });
    selectAll.addEventListener('change', () => {
        body.querySelectorAll('[data-select-customer]').forEach(input => { if (!input.closest('tr').hidden && !input.disabled) input.checked = selectAll.checked; });
        syncSelection();
    });
    body.addEventListener('change', event => {
        if (event.target.matches('[data-customer-priority]')) event.target.closest('tr').querySelector('[data-select-customer]').checked = true;
        syncSelection();
    });
    assignButton.addEventListener('click', async () => {
        if (!state || state.busy) return;
        const customers = selectedRows().map(row => ({ khach_hang_id: row.dataset.customerId, uu_tien: row.querySelector('[data-customer-priority]').checked }));
        if (!customers.length) return;
        const current = state;
        busy(true); showError('');
        try {
            const accepted = await window.KvConfirm.ask('Gán ' + customers.length + ' khách hàng đã chọn cho xe ' + current.vehicleName + '?', { title: 'Xác nhận gán khách hàng', confirmLabel: 'Gán khách hàng' });
            if (!accepted) return;
            await request(saveUrl(current.panel), { xe_id: current.panel.dataset.customerVehicle, action: 'assign', customers });
            invalidatePanels();
            busy(false); close();
            await loadPanel(current.panel, true);
            notify('Đã gán ' + customers.length + ' khách hàng cho xe.', 'success');
        } catch (failure) { showError(failure.message); }
        finally { if (state === current) busy(false); }
    });
    document.addEventListener('click', event => {
        const button = event.target.closest('[data-assign-customers]');
        if (button && !button.disabled) open(button.closest('[data-car-panel="customers"]'));
    });
    document.addEventListener('change', async event => {
        const input = event.target;
        if (!input.matches('[data-customer-priority]') || modal.contains(input)) return;
        const panel = input.closest('[data-car-panel="customers"]');
        const previous = !input.checked;
        input.disabled = true;
        try {
            await request(saveUrl(panel), { xe_id: panel.dataset.customerVehicle, action: 'priority', khach_hang_id: input.closest('tr').dataset.customerId, uu_tien: input.checked });
            invalidatePanels(); await loadPanel(panel, true);
        } catch (failure) { input.checked = previous; notify(failure.message, 'error'); }
        finally { input.disabled = false; }
    });
    modal.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
        if (event.key !== 'Tab') return;
        const controls = Array.from(modal.querySelectorAll('button, input, a[href]')).filter(input => !input.disabled && input.getClientRects().length && !input.closest('tr[hidden]'));
        const first = controls[0], last = controls[controls.length - 1];
        if (!first) { event.preventDefault(); return; }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    window.VehicleCustomers = { load(detail) {
        const panel = detail.querySelector('[data-car]:not([hidden]) [data-car-panel="customers"]');
        if (panel) return loadPanel(panel);
    } };
})();
