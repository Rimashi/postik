import { request } from './client.js';
export const adminGet = (path, params = {}) => request(`/admin/${path}?${new URLSearchParams(params)}`);
export const adminWrite = (path, method, body) => request(`/admin/${path}`, {method, body});
