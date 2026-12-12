const NB = {
  token: () => localStorage.getItem("nb_access_token"),
  async request(path, options={}) {
    const cfg = window.NEEDBRIDGE_CONFIG || {};
    const headers = { "Content-Type":"application/json", ...(options.headers||{}) };
    if (this.token()) headers.Authorization = `Bearer ${this.token()}`;
    const response = await fetch(`${cfg.API_BASE_URL || ""}/api${path}`, { ...options, headers });
    const result = await response.json().catch(()=>({success:false,error:"Invalid server response"}));
    if (!response.ok || result.success === false) throw new Error(result.error || `Request failed (${response.status})`);
    return result;
  },
  list: (table, query="") => NB.request(`/${table}${query}`),
  create: (table, body) => NB.request(`/${table}`, {method:"POST",body:JSON.stringify(body)}),
  update: (table,id,body) => NB.request(`/${table}/${id}`,{method:"PATCH",body:JSON.stringify(body)}),
  action: (path,body={}) => NB.request(path,{method:"POST",body:JSON.stringify(body)})
};