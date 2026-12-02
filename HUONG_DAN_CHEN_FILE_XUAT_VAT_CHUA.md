# HƯỚNG DẪN – XUẤT VẬT CHỨA (bản Quanly_cuahang(2).zip)

Tích hợp trực tiếp vào phiên bản dự án mà bạn mới gửi. Đường dẫn trang: http://localhost:3000/vat-chua/xuat

**5 FILE MỚI – CHÉP ĐƯỢC** (không trùng bản ZIP gốc):
- controllers/vatChuaXuat.controller.js
- routes/vatChuaXuat.js
- views/vat-chua/xuat/index.ejs
- public/stylesheets/pages/vat-chua-xuat.css
- public/javascripts/vat-chua-xuat-list.js

**2 FILE DÙNG CHUNG – ĐÃ TÍCH HỢP, CÓ NGUY CƠ GHI ĐÈ THAY ĐỔI SAU KHI BẠN GỬI ZIP**:
- app.js: thêm `app.use('/vat-chua/xuat', require('./routes/vatChuaXuat'));` ngay TRƯỚC `app.use('/vat-chua', vatChuaRouter);`
- views/partials/header.ejs: thêm `<a href="/vat-chua/xuat" class="nav-mega-item">Xuất vật chứa</a>` ngay SAU mục Nhập vật chứa

Nếu 2 file trên đã được Codex sửa tiếp sau thời điểm xuất ZIP, KHÔNG chép đè. Hãy dùng gói 5 file mới và thêm đúng 2 dòng nêu trên vào file mới nhất của máy bạn.

Lưu ý: Giữ nguyên `views/vat-chua/nhap.ejs`, `routes/vatChua.js`, `controllers/vatChua.controller.js`, `services/vatChuaExport.service.js` và toàn bộ chức năng Nhập vật chứa. Không sao chép lại bản cũ.

Trang mới chỉ hiển thị phiếu xuất vật chứa thủ công (source_type manual, đối tượng khách hàng hoặc nhà cung cấp). Dùng POST /vat-chua/xuat và API sửa /vat-chua/xuat/:id/edit hiện có. Không tạo nghiệp vụ thay đổi tồn kho riêng.

Sau khi chép đè: dừng/chạy lại server Node, mở /vat-chua/xuat rồi Ctrl + Shift + R. Nên kiểm thử trên dữ liệu thử trước khi dùng thực tế, đặc biệt các phiếu có thu tiền và sửa phiếu.
