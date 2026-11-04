// Public surface of M08 Customer (#customer). Built: registration, search / quick add, categories, consent history, duplicate detection (UC-141, 144, 147, 112, 154 partly).
export {
  listCategories,
  createCategory,
  updateCategory,
  getCustomer,
  searchCustomers,
  createCustomer,
  updateCustomer,
  setCustomerStatus,
  requireActiveCustomer,
  findDuplicates,
  getConsents,
  setConsents,
  hasConsent,
  customerProvisioner,
} from '../application/customers.ts';
export type { CategoryView, CustomerView, ConsentView } from '../application/customers.ts';
