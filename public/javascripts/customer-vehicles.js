(function () {
    'use strict';
    document.addEventListener('change', async function (event) {
        const input = event.target;
        if (!input.matches('[data-customer-vehicle-priority]')) return;
        const pane = input.closest('[data-tab-pane="vehicles"]');
        if (!pane) return;
        const previous = !input.checked;
        if (pane.getAttribute('aria-busy') === 'true') { input.checked = previous; return; }
        const controls = Array.from(pane.querySelectorAll('[data-customer-vehicle-priority]')).map(control => ({ control, disabled: control.disabled }));
        const error = pane.querySelector('[data-customer-vehicles-error]');
        error.hidden = true; error.textContent = '';
        pane.setAttribute('aria-busy', 'true');
        controls.forEach(({ control }) => { control.disabled = true; });
        try {
            const response = await fetch('/doi-tac-giao-hang/' + encodeURIComponent(input.dataset.partnerId) + '/vehicles/customers/save', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify({ action: 'priority', xe_id: input.dataset.vehicleId, khach_hang_id: input.dataset.customerId, uu_tien: input.checked })
            });
            const data = await response.json().catch(() => null);
            if (!response.ok || !data?.success) throw new Error(data?.message || 'Không cập nhật được xe ưu tiên. Vui lòng thử lại.');
            if (input.checked) controls.forEach(({ control }) => { if (control !== input) control.checked = false; });
        } catch (failure) {
            input.checked = previous;
            error.textContent = failure.message; error.hidden = false;
        } finally {
            controls.forEach(({ control, disabled }) => { control.disabled = disabled; });
            pane.removeAttribute('aria-busy');
        }
    });
    const modal = document.getElementById('customerCarrierModal');
    if (!modal) return;
    const form = document.getElementById('customerCarrierForm');
    const partnerSelect = document.getElementById('customerCarrierPartner');
    const vehicleSelect = document.getElementById('customerCarrierVehicle');
    const priority = document.getElementById('customerCarrierPriority');
    const submit = document.getElementById('customerCarrierSubmit');
    const error = document.getElementById('customerCarrierError');
    const retry = document.getElementById('customerCarrierRetry');
    const empty = document.getElementById('customerCarrierEmpty');
    const driver = document.getElementById('customerCarrierDriver');
    let current = null;

    async function request(url, body) {
        const response = await fetch(url, { credentials: 'same-origin',
            headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
            ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
        const json = await response.json().catch(() => null);
        if (!response.ok || !json?.success) throw new Error(json?.message || 'Không xử lý được yêu cầu. Vui lòng thử lại.');
        return json.data;
    }
    function message(text) {
        error.textContent = text || '';
        error.hidden = !text;
    }
    function options(select, rows, placeholder, label) {
        select.replaceChildren(new Option(placeholder, ''));
        rows.forEach(row => select.add(new Option(label(row), String(row._id))));
    }
    function selectedPartner() { return current?.partners.find(partner => String(partner._id) === partnerSelect.value); }
    function selectedVehicle() { return selectedPartner()?.vehicles.find(vehicle => String(vehicle._id) === vehicleSelect.value); }
    function sync() {
        const locked = !current || current.loading || current.busy || current.saved;
        partnerSelect.disabled = locked || !current.partners.length;
        vehicleSelect.disabled = locked || !selectedPartner();
        priority.disabled = locked || !selectedVehicle();
        submit.disabled = locked || !selectedVehicle();
        modal.querySelectorAll('[data-customer-carrier-close]').forEach(button => { button.disabled = !!current?.busy; });
        retry.disabled = !!current?.busy || !!current?.loading;
        submit.textContent = current?.busy ? 'Đang thêm…' : current?.saved ? 'Đã thêm' : 'Thêm';
        modal.setAttribute('aria-busy', String(!!current?.busy || !!current?.loading));
    }
    function changePartner() {
        options(vehicleSelect, selectedPartner()?.vehicles || [], 'Chọn xe',
            vehicle => [vehicle.ma_xe, vehicle.bien_so_xe].filter(Boolean).join(' · '));
        vehicleSelect.value = '';
        priority.checked = false;
        driver.textContent = '';
        sync();
    }
    function close() {
        if (!current || current.busy) return;
        const previous = current;
        current = null;
        modal.classList.remove('is-visible');
        modal.setAttribute('aria-hidden', 'true');
        document.body.style.overflow = previous.overflow;
        const opener = previous.pane?.querySelector('[data-open-customer-carrier]') || previous.opener;
        if (opener?.isConnected) opener.focus();
    }
    async function loadOptions(state) {
        state.loading = true;
        state.partners = [];
        message('');
        retry.hidden = true;
        empty.hidden = true;
        options(partnerSelect, [], 'Đang tải nhà xe…', row => row.ten_doi_tac);
        changePartner();
        try {
            const data = await request('/khach-hang/api/' + encodeURIComponent(state.customerId) + '/vehicle-options');
            if (current !== state) return;
            state.partners = data.partners || [];
            document.getElementById('customerCarrierContext').textContent = 'Khách hàng: '
                + [data.customer.ma_khach_hang, data.customer.ten_khach_hang].filter(Boolean).join(' · ');
            options(partnerSelect, state.partners, 'Chọn nhà xe',
                partner => [partner.ma_doi_tac, partner.ten_doi_tac].filter(Boolean).join(' · '));
            empty.hidden = state.partners.length > 0;
            if (!state.partners.length) retry.hidden = false;
        } catch (failure) {
            if (current !== state) return;
            message(failure.message);
            options(partnerSelect, [], 'Không tải được nhà xe', row => row.ten_doi_tac);
            retry.hidden = false;
        } finally {
            if (current === state) { state.loading = false; sync(); }
        }
    }
    document.addEventListener('click', function(event) {
        const opener = event.target.closest('[data-open-customer-carrier]');
        if (!opener || opener.disabled || current) return;
        event.preventDefault();
        const pane = opener.closest('[data-tab-pane="vehicles"]');
        if (pane?.getAttribute('aria-busy') === 'true') return;
        current = { customerId: opener.dataset.customerId, pane, opener, partners: [], loading: false,
            busy: false, saved: false, overflow: document.body.style.overflow };
        form.reset();
        document.getElementById('customerCarrierContext').textContent = 'Đang tải danh sách nhà xe…';
        driver.textContent = '';
        modal.setAttribute('aria-hidden', 'false');
        modal.classList.add('is-visible');
        document.body.style.overflow = 'hidden';
        loadOptions(current);
        modal.querySelector('[data-customer-carrier-close]').focus();
    });
    modal.querySelectorAll('[data-customer-carrier-close]').forEach(button => button.addEventListener('click', close));
    partnerSelect.addEventListener('change', function() { message(''); changePartner(); });
    vehicleSelect.addEventListener('change', function() {
        message('');
        priority.checked = false;
        const vehicle = selectedVehicle();
        driver.textContent = vehicle?.tai_xe_ten ? 'Tài xế: ' + vehicle.tai_xe_ten : '';
        sync();
    });
    async function refresh(state) {
        if (!state.pane?.isConnected) return;
        const response = await fetch('/khach-hang/api/' + encodeURIComponent(state.customerId) + '/vehicles',
            { credentials: 'same-origin', headers: { Accept: 'text/html' } });
        if (!response.ok) throw new Error('Đã thêm nhà xe nhưng chưa tải lại được danh sách. Vui lòng bấm Tải lại danh sách.');
        const html = await response.text();
        if (state.pane.isConnected) { state.pane.innerHTML = html; state.pane.setAttribute('data-lazy-loaded', '1'); }
    }
    retry.addEventListener('click', async function() {
        const state = current;
        if (!state || state.busy || state.loading) return;
        if (!state.saved) { loadOptions(state); return; }
        state.busy = true; message(''); sync();
        try { await refresh(state); state.busy = false; close(); }
        catch (failure) { message(failure.message); }
        finally { if (current === state) { state.busy = false; sync(); } }
    });
    form.addEventListener('submit', async function(event) {
        event.preventDefault();
        const state = current;
        if (!state || state.busy || state.loading || state.saved) return;
        const vehicle = selectedVehicle();
        if (!vehicle) { message('Vui lòng chọn nhà xe và xe.'); return; }
        state.busy = true; message(''); sync();
        try {
            await request('/doi-tac-giao-hang/' + encodeURIComponent(partnerSelect.value) + '/vehicles/customers/save', {
                action: 'assign', xe_id: String(vehicle._id), customers: [{ khach_hang_id: state.customerId, uu_tien: priority.checked }]
            });
            state.saved = true;
            await refresh(state);
            state.busy = false;
            close();
        } catch (failure) {
            message(failure.message);
            if (state.saved) retry.hidden = false;
        } finally {
            if (current === state) { state.busy = false; sync(); }
        }
    });
    modal.addEventListener('keydown', function(event) {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
        if (event.key !== 'Tab') return;
        const controls = Array.from(modal.querySelectorAll('button, select, input, a[href]'))
            .filter(input => !input.disabled && input.getClientRects().length);
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
})();
