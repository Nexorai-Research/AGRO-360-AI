-- 0055 M10 closing slice.
-- Fix found by the M10 scheduler test (UC-368): the PO dispatcher (M06 UC-097, run by the scheduler) locks and updates procurement.po_send_log rows (FOR UPDATE, status SENT / FAILED,
-- provider reference) but agro_app only had SELECT and INSERT on it, so every scheduled pass failed for every franchise with "permission denied for table po_send_log".
GRANT UPDATE ON procurement.po_send_log TO agro_app;
