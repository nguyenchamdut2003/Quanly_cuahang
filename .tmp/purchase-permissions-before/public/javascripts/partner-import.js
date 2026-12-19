(function () {
    'use strict';
    const toggle = document.getElementById('partnerImportToggle');
    const menu = document.getElementById('partnerImportMenu');
    const pick = document.getElementById('partnerImportPickBtn');
    const form = document.getElementById('partnerImportForm');
    const input = document.getElementById('partnerImportFile');
    if (!toggle || !menu || !pick || !form || !input) return;
    const maxFileSize = 5 * 1024 * 1024;
    let submitting = false;
    function close(restoreFocus) {
        menu.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'false');
        if (restoreFocus) toggle.focus();
    }
    function setSubmitting(value) {
        submitting = value;
        toggle.disabled = value;
        pick.disabled = value;
        toggle.textContent = value ? 'Đang thêm từ file…' : 'Thêm bằng file ▾';
        form.setAttribute('aria-busy', String(value));
    }
    toggle.addEventListener('click', function (event) {
        event.stopPropagation();
        if (submitting) return;
        const open = menu.classList.toggle('is-open');
        toggle.setAttribute('aria-expanded', String(open));
    });
    toggle.addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowDown' || submitting) return;
        event.preventDefault();
        menu.classList.add('is-open');
        toggle.setAttribute('aria-expanded', 'true');
        menu.querySelector('[role="menuitem"]').focus();
    });
    menu.addEventListener('keydown', function (event) {
        if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
        const step = event.key === 'ArrowDown' ? 1 : -1;
        items[(items.indexOf(document.activeElement) + step + items.length) % items.length].focus();
    });
    pick.addEventListener('click', function () {
        if (submitting) return;
        close(true);
        input.value = '';
        input.click();
    });
    input.addEventListener('change', function () {
        if (submitting) return;
        const file = input.files && input.files[0];
        if (!file) return;
        if (!/\.xlsx$/i.test(file.name)) {
            window.KvToast.show({ icon: 'error', text: 'Chỉ chấp nhận file Excel (.xlsx). Vui lòng dùng file mẫu.' });
            input.value = '';
            return;
        }
        if (file.size > maxFileSize) {
            window.KvToast.show({ icon: 'error', text: 'File Excel không được vượt quá 5 MB.' });
            input.value = '';
            return;
        }
        if (!file.size) {
            window.KvToast.show({ icon: 'error', text: 'File Excel trống. Vui lòng chọn lại file có dữ liệu.' });
            input.value = '';
            return;
        }
        if (window.showGlobalLoading('Đang thêm nhà xe và danh sách xe từ file…') === false) return;
        close(false);
        setSubmitting(true);
        try { HTMLFormElement.prototype.submit.call(form); }
        catch (error) {
            setSubmitting(false);
            if (typeof window.hideGlobalLoading === 'function') window.hideGlobalLoading();
            window.KvToast.show({ icon: 'error', text: 'Không gửi được file Excel. Vui lòng thử lại.' });
        }
    });
    document.addEventListener('click', function (event) {
        if (!menu.contains(event.target) && !toggle.contains(event.target)) close(false);
    });
    document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && menu.classList.contains('is-open')) {
            event.preventDefault();
            close(true);
        }
    });
    window.addEventListener('pageshow', function () { setSubmitting(false); input.value = ''; });
})();
