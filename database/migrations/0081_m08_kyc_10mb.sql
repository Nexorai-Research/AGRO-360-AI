-- 0081 M08 customers issues list, task 10: a KYC / guarantor document may be up to 10 MB (it was 2 MB). The size is still checked in the application before anything is stored; this is the database's own limit.
ALTER TABLE customer.kyc_document DROP CONSTRAINT kyc_document_size_bytes_check;
ALTER TABLE customer.kyc_document ADD CONSTRAINT kyc_document_size_bytes_check CHECK (size_bytes BETWEEN 1 AND 10485760);
