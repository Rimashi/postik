import { request } from './client.js';
export const listWarnings = () => request('/work/warnings');
export const listWork = () => request('/work');
export const getWork = id => request(`/work/${Number(id)}`);
export const createWork = data => request('/work',{method:'POST',body:data});
export const saveWork = (id,data) => request(`/work/${Number(id)}`,{method:'PUT',body:data});
export const publishWork = (id,revision) => request(`/work/${Number(id)}/publish`,{method:'POST',body:{edit_revision:revision}});
export const deleteWork = (id,revision) => request(`/work/${Number(id)}?revision=${Number(revision)}`,{method:'DELETE'});
export const workStatuses = {draft:'Черновик',published:'Опубликовано',revision:'На доработку',review:'На рассмотрении',blocked:'Заблокировано'};
