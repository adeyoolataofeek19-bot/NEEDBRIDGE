// Browser authentication uses the public Supabase anon key only.
window.NBAuth = {
  _client: null,
  _listenerReady: false,
  client() {
    const c=window.NEEDBRIDGE_CONFIG;
    if (!window.supabase || !c?.SUPABASE_URL || !c?.SUPABASE_ANON_KEY || c.SUPABASE_URL.includes("YOUR_PROJECT")) throw new Error("Add your Supabase URL and anon key in config.js first.");
    if(!this._client) this._client=window.supabase.createClient(c.SUPABASE_URL,c.SUPABASE_ANON_KEY);
    return this._client;
  },
  async syncSession() {
    const client=this.client();
    const {data,error}=await client.auth.getSession();
    if(error) throw error;
    if(!this._listenerReady){
      client.auth.onAuthStateChange((_event,session)=>{
        if(session?.access_token) localStorage.setItem("nb_access_token",session.access_token);
        else localStorage.removeItem("nb_access_token");
      });
      this._listenerReady=true;
    }
    const session=data.session;
    if(session?.access_token) localStorage.setItem("nb_access_token",session.access_token);
    else localStorage.removeItem("nb_access_token");
    return session;
  }
};
