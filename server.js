require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { createClient } = require("@supabase/supabase-js");
const crypto = require("crypto");

const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.CLIENT_ORIGIN === "*" ? true : process.env.CLIENT_ORIGIN?.split(","), credentials: true }));
app.use(express.json({ limit: "1mb", verify:(req,res,buf)=>{req.rawBody=Buffer.from(buf);} }));

const required = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"];
const missing = required.filter(k => !process.env[k]);
const adminDb = missing.length ? null : createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const publicDb = missing.length ? null : createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });

const TABLES = new Set([
  "profiles","business_profiles","service_listings","marketplace_requests","offers","orders",
  "bookings","projects","project_members","project_milestones","tracking_events",
  "wallet_accounts","wallet_ledger","payout_requests","arena_posts","arena_experiences",
  "arena_purchases","notifications","disputes","subscriptions","add_on_purchases",
  "promotion_campaigns","audit_logs","platform_settings"
]);
const OWNED = new Set([
  "profiles","business_profiles","service_listings","marketplace_requests","offers","orders",
  "bookings","projects","project_members","project_milestones","tracking_events",
  "wallet_accounts","wallet_ledger","payout_requests","arena_posts","arena_experiences",
  "arena_purchases","notifications","disputes","subscriptions","add_on_purchases","promotion_campaigns"
]);

function fail(res, status, message) { return res.status(status).json({ success:false, error:message }); }
async function auth(req,res,next) {
  if (!publicDb) return fail(res,503,"Backend is not configured. Add Supabase credentials to the server environment.");
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i,"");
  if (!token) return fail(res,401,"Sign in is required.");
  const { data, error } = await publicDb.auth.getUser(token);
  if (error || !data?.user) return fail(res,401,"Session is invalid or expired.");
  req.user = data.user;
  const { data: profile } = await adminDb.from("profiles").select("role, membership_status").eq("id", req.user.id).maybeSingle();
  req.profile = profile || { role:"member", membership_status:"free" };
  next();
}
function adminOnly(req,res,next) {
  if (req.profile?.role !== "admin") return fail(res,403,"Administrator permission required.");
  next();
}
async function hasActivePro(userId) {
  const {data,error}=await adminDb.from("subscriptions").select("id").eq("user_id",userId).eq("plan","pro").eq("status","active").gt("ends_at",new Date().toISOString()).limit(1);
  return !error && !!data?.length;
}
async function hasActiveBI(userId) {
  const {data,error}=await adminDb.from("add_on_purchases").select("id").eq("user_id",userId).eq("add_on_type","business_intelligence").eq("status","paid").gt("ends_at",new Date().toISOString()).limit(1);
  return !error && !!data?.length;
}
async function biOnly(req,res,next) {
  if(req.profile?.role==="admin") return next();
  if(!await hasActivePro(req.user.id)) return fail(res,403,"An active, unexpired Pro subscription is required.");
  if(!await hasActiveBI(req.user.id)) return fail(res,403,"The Business Intelligence add-on must be active. Purchase it from Membership after activating Pro.");
  next();
}

function cleanObject(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out = {};
  for (const [k,v] of Object.entries(input)) {
    if (["id","created_at","updated_at","user_id","owner_id","status","role","membership_status"].includes(k)) continue;
    if (typeof v === "string") out[k] = v.trim().slice(0,10000);
    else if (v === null || ["number","boolean"].includes(typeof v) || Array.isArray(v) || (typeof v === "object")) out[k] = v;
  }
  return out;
}
app.get("/health", (req,res) => res.json({success:true,service:"NEEDBRIDGE API",configured:!!adminDb}));
// Generic signed webhook contract. A real gateway must be configured to send this exact
// normalized event shape; no provider is assumed or marked live by this endpoint.
app.post("/webhooks/payments/:provider", async (req,res) => {
  const secret=process.env.PAYMENT_WEBHOOK_SECRET;
  if(!secret || !adminDb) return fail(res,503,"Payment webhook is not configured.");
  const signature=String(req.headers["x-nb-signature"]||"").replace(/^sha256=/i,"");
  const expected=crypto.createHmac("sha256",secret).update(req.rawBody||Buffer.alloc(0)).digest("hex");
  const a=Buffer.from(signature,"hex"), b=Buffer.from(expected,"hex");
  if(!signature || a.length!==b.length || !crypto.timingSafeEqual(a,b)) return fail(res,401,"Invalid payment webhook signature.");
  const event=req.body||{};
  if(!event.event_id || !event.type || !event.reference) return fail(res,400,"Webhook requires event_id, type and reference.");
  let {data:inserted,error:insertError}=await adminDb.from("payment_events").insert({event_id:String(event.event_id),provider:String(req.params.provider).slice(0,60),event_type:String(event.type).slice(0,80),reference:String(event.reference),payload:event,processing_status:"processing"}).select("id").single();
  if(insertError){
    if(insertError.code==="23505"){
      const {data:prior}=await adminDb.from("payment_events").select("id,processing_status").eq("event_id",String(event.event_id)).maybeSingle();
      if(!prior) return fail(res,400,"Duplicate webhook record could not be recovered.");
      if(prior.processing_status==="processed") return res.json({success:true,duplicate:true});
      const {error:retryError}=await adminDb.from("payment_events").update({processing_status:"processing",error_message:null}).eq("id",prior.id);
      if(retryError) return fail(res,400,"Failed webhook event could not be retried.");
      inserted={id:prior.id};
    } else return fail(res,400,"Webhook event could not be recorded.");
  }
  try{
    if(event.type==="subscription.paid"){
      const {data:sub,error}=await adminDb.from("subscriptions").select("id,user_id,plan,status").eq("id",event.reference).single();
      if(error||!sub||!["pending","active"].includes(sub.status)||Number(event.amount)!==3000||String(event.currency||"NGN").toUpperCase()!=="NGN") throw new Error("Subscription payment reference or amount is invalid.");
      const now=new Date(), end=new Date(now.getTime()+30*24*60*60*1000);
      if(sub.status==="pending"){
        const {error:updateError}=await adminDb.from("subscriptions").update({status:"active",starts_at:now.toISOString(),ends_at:end.toISOString(),provider_reference:String(event.provider_reference||event.event_id)}).eq("id",sub.id);
        if(updateError) throw updateError;
      }
      const {error:profileError}=await adminDb.from("profiles").update({membership_status:"pro"}).eq("id",sub.user_id);
      if(profileError) throw profileError;
    } else if(event.type==="arena.purchase.paid"){
      const {data:purchase,error}=await adminDb.from("arena_purchases").select("id,amount,status").eq("id",event.reference).single();
      if(error||!purchase||!["awaiting_payment","paid"].includes(purchase.status)||Number(event.amount)!==Number(purchase.amount)||String(event.currency||"NGN").toUpperCase()!=="NGN") throw new Error("Arena purchase payment reference or amount is invalid.");
      if(purchase.status==="awaiting_payment"){
        const {error:updateError}=await adminDb.from("arena_purchases").update({status:"paid",payment_reference:String(event.provider_reference||event.event_id)}).eq("id",purchase.id);
        if(updateError) throw updateError;
      }
    } else if(event.type==="addon.paid"){
      const {data:addon,error}=await adminDb.from("add_on_purchases").select("id,amount,user_id,status,add_on_type").eq("id",event.reference).single();
      if(error||!addon||!["awaiting_payment","paid"].includes(addon.status)||Number(event.amount)!==Number(addon.amount)||String(event.currency||"NGN").toUpperCase()!=="NGN"||!await hasActivePro(addon.user_id)) throw new Error("Add-on payment reference, amount or Pro entitlement is invalid.");
      const addonUpdate={status:"paid"};
      if(addon.status==="awaiting_payment"&&addon.add_on_type==="business_intelligence"){
        const {data:activeBI}=await adminDb.from("add_on_purchases").select("ends_at").eq("user_id",addon.user_id).eq("add_on_type","business_intelligence").eq("status","paid").gt("ends_at",new Date().toISOString()).order("ends_at",{ascending:false}).limit(1);
        const base=activeBI?.[0]?.ends_at&&new Date(activeBI[0].ends_at)>new Date()?new Date(activeBI[0].ends_at):new Date();
        addonUpdate.ends_at=new Date(base.getTime()+30*24*60*60*1000).toISOString();
      }
      if(addon.status==="awaiting_payment"){
        const {error:updateError}=await adminDb.from("add_on_purchases").update(addonUpdate).eq("id",addon.id);
        if(updateError) throw updateError;
      }
    } else if(event.type==="payout.paid"){
      const {data:payout,error}=await adminDb.from("payout_requests").select("id,amount,user_id,status").eq("id",event.reference).single();
      if(error||!payout||!["approved","paid"].includes(payout.status)||Number(event.amount)!==Number(payout.amount)||String(event.currency||"NGN").toUpperCase()!=="NGN") throw new Error("Payout reference or amount is invalid.");
      const {error:settleError}=await adminDb.rpc("nb_complete_payout",{p_payout_id:payout.id,p_provider_reference:String(event.provider_reference||event.event_id)});
      if(settleError) throw settleError;
    } else throw new Error("Unsupported normalized payment event type.");
    await adminDb.from("payment_events").update({processing_status:"processed",processed_at:new Date().toISOString()}).eq("id",inserted.id);
    res.json({success:true,processed:true});
  }catch(error){
    await adminDb.from("payment_events").update({processing_status:"failed",error_message:String(error.message||"Processing failed").slice(0,500)}).eq("id",inserted.id);
    return fail(res,400,error.message||"Payment event processing failed.");
  }
});

// Optional normalized logistics webhook. It records only provider-supplied events;
// no GPS coordinates or courier status are fabricated by NEEDBRIDGE.
app.post("/webhooks/logistics/:provider", async (req,res) => {
  const secret=process.env.LOGISTICS_WEBHOOK_SECRET;
  if(!secret || !adminDb) return fail(res,503,"Logistics webhook is not configured.");
  const signature=String(req.headers["x-nb-signature"]||"").replace(/^sha256=/i,"");
  const expected=crypto.createHmac("sha256",secret).update(req.rawBody||Buffer.alloc(0)).digest("hex");
  const a=Buffer.from(signature,"hex"), b=Buffer.from(expected,"hex");
  if(!signature || a.length!==b.length || !crypto.timingSafeEqual(a,b)) return fail(res,401,"Invalid logistics webhook signature.");
  const event=req.body||{};
  if(!event.event_id || !event.external_reference || !event.title) return fail(res,400,"Logistics event requires event_id, external_reference and title.");
  const ref=String(event.external_reference);
  let order=null, booking=null;
  const orderResult=await adminDb.from("orders").select("id,user_id,provider_id").eq("id",ref).maybeSingle();
  if(orderResult.data) order=orderResult.data;
  if(!order){const bookingResult=await adminDb.from("bookings").select("id,user_id,provider_id").eq("id",ref).maybeSingle();if(bookingResult.data) booking=bookingResult.data;}
  const record=order||booking;
  if(!record) return fail(res,404,"No matching order or booking was found for this logistics reference.");
  const {data:logged,error:logError}=await adminDb.from("logistics_webhook_events").insert({event_id:String(event.event_id),provider:String(req.params.provider).slice(0,60),external_reference:ref,payload:event}).select("id").single();
  if(logError){if(logError.code==="23505") return res.json({success:true,duplicate:true});return fail(res,400,"Logistics event could not be recorded.");}
  const {error}=await adminDb.from("tracking_events").insert({user_id:record.user_id,order_id:order?.id||null,booking_id:booking?.id||null,event_title:String(event.title).slice(0,160),event_detail:String(event.detail||"").slice(0,2000),event_status:"provider_reported"});
  if(error){await adminDb.from("logistics_webhook_events").delete().eq("id",logged.id);return fail(res,400,"Tracking event could not be added.");}
  res.json({success:true,recorded:true,note:"Provider-reported event added to the tracking timeline. Location data is shown only if supplied by the provider and separately implemented."});
});

app.use("/api", auth);

app.get("/api/me", async (req,res) => {
  const { data, error } = await adminDb.from("profiles").select("*").eq("id",req.user.id).maybeSingle();
  if (error) return fail(res,500,error.message);
  res.json({success:true,user:req.user,profile:data});
});

// Safe list/read API. RLS remains enabled in SQL; server checks ownership for private tables.
app.get("/api/:table", async (req,res) => {
  const { table } = req.params;
  if (!TABLES.has(table)) return fail(res,404,"Unknown resource.");
  const limit = Math.min(Math.max(parseInt(req.query.limit || "50",10),1),100);
  let query = adminDb.from(table).select("*").order(table==="platform_settings"?"updated_at":"created_at",{ascending:false}).limit(limit);
  const adminTables = new Set(["profiles","audit_logs","platform_settings"]);
  if (adminTables.has(table) && req.profile.role !== "admin") return fail(res,403,"Administrator permission required.");
  if (OWNED.has(table) && req.profile.role !== "admin") {
    if (table === "marketplace_requests") query = query.or(`user_id.eq.${req.user.id},status.eq.open`);
    else if (table === "service_listings") query = query.or(`user_id.eq.${req.user.id},and(visibility.eq.public,status.eq.active)`);
    else if (table === "arena_posts") query = query.or(`user_id.eq.${req.user.id},and(visibility.eq.public,status.eq.published)`);
    else if (table === "arena_experiences") query = query.or(`user_id.eq.${req.user.id},status.eq.published`);
    else if (table === "orders" || table === "bookings") query = query.or(`user_id.eq.${req.user.id},provider_id.eq.${req.user.id}`);
    else if (table === "arena_purchases") {
      const {data:experiences}=await adminDb.from("arena_experiences").select("id").eq("user_id",req.user.id);
      const ids=(experiences||[]).map(x=>x.id);
      query=ids.length?query.or(`user_id.eq.${req.user.id},experience_id.in.(${ids.join(",")})`):query.eq("user_id",req.user.id);
    } else if (table === "offers") {
      const {data: ownedRequests} = await adminDb.from("marketplace_requests").select("id").eq("user_id",req.user.id);
      const ids = (ownedRequests||[]).map(x=>x.id);
      query = ids.length ? query.or(`user_id.eq.${req.user.id},request_id.in.(${ids.join(",")})`) : query.eq("user_id",req.user.id);
    } else if (table === "tracking_events") {
      const [{data:orders},{data:bookings}] = await Promise.all([
        adminDb.from("orders").select("id").or(`user_id.eq.${req.user.id},provider_id.eq.${req.user.id}`),
        adminDb.from("bookings").select("id").or(`user_id.eq.${req.user.id},provider_id.eq.${req.user.id}`)
      ]);
      const orderIds=(orders||[]).map(x=>x.id), bookingIds=(bookings||[]).map(x=>x.id);
      const clauses=[`user_id.eq.${req.user.id}`];
      if(orderIds.length) clauses.push(`order_id.in.(${orderIds.join(",")})`);
      if(bookingIds.length) clauses.push(`booking_id.in.(${bookingIds.join(",")})`);
      query=query.or(clauses.join(","));
    } else if (table === "projects") {
      const {data:members}=await adminDb.from("project_members").select("project_id").eq("user_id",req.user.id);
      const ids=(members||[]).map(x=>x.project_id);
      query=ids.length?query.or(`user_id.eq.${req.user.id},id.in.(${ids.join(",")})`):query.eq("user_id",req.user.id);
    } else if (table === "project_members") {
      const {data:projects}=await adminDb.from("projects").select("id").eq("user_id",req.user.id);
      const ids=(projects||[]).map(x=>x.id);
      query=ids.length?query.or(`user_id.eq.${req.user.id},project_id.in.(${ids.join(",")})`):query.eq("user_id",req.user.id);
    } else if (table === "project_milestones") {
      const [{data:projects},{data:members}]=await Promise.all([
        adminDb.from("projects").select("id").eq("user_id",req.user.id),
        adminDb.from("project_members").select("project_id").eq("user_id",req.user.id)
      ]);
      const ids=[...new Set([...(projects||[]).map(x=>x.id),...(members||[]).map(x=>x.project_id)])];
      query=ids.length?query.or(`user_id.eq.${req.user.id},project_id.in.(${ids.join(",")})`):query.eq("user_id",req.user.id);
    } else if (table === "disputes") {
      const [{data:orders},{data:bookings}]=await Promise.all([
        adminDb.from("orders").select("id").or(`user_id.eq.${req.user.id},provider_id.eq.${req.user.id}`),
        adminDb.from("bookings").select("id").or(`user_id.eq.${req.user.id},provider_id.eq.${req.user.id}`)
      ]);
      const clauses=[`user_id.eq.${req.user.id}`];
      const oi=(orders||[]).map(x=>x.id), bi=(bookings||[]).map(x=>x.id);
      if(oi.length) clauses.push(`order_id.in.(${oi.join(",")})`);
      if(bi.length) clauses.push(`booking_id.in.(${bi.join(",")})`);
      query=query.or(clauses.join(","));
    } else query = query.eq("user_id",req.user.id);
  }
  if (req.query.mine === "1") {
    if(!OWNED.has(table)) return fail(res,400,"This resource does not support owner filtering.");
    query=query.eq("user_id",req.user.id);
  }
  if (req.query.status) query = query.eq("status",String(req.query.status).slice(0,40));
  const { data,error } = await query;
  if (error) return fail(res,400,error.message);
  let rows=data||[];
  if(table==="service_listings"&&rows.length){
    const ids=[...new Set(rows.map(r=>r.user_id).filter(Boolean))];
    const [{data:businesses},{data:profiles}]=await Promise.all([
      adminDb.from("business_profiles").select("user_id,business_name").in("user_id",ids),
      adminDb.from("profiles").select("id,display_name").in("id",ids)
    ]);
    const businessMap=new Map((businesses||[]).map(b=>[b.user_id,b.business_name]));
    const profileMap=new Map((profiles||[]).map(p=>[p.id,p.display_name]));
    rows=rows.map(r=>({...r,provider_name:businessMap.get(r.user_id)||profileMap.get(r.user_id)||"Provider"}));
  }
  res.json({success:true,data:rows});
});

// A member may opt into provider tools, but can never self-assign administrator access.
app.post("/api/provider/activate", async (req,res) => {
  const {data,error}=await adminDb.from("profiles").update({role:"provider"}).eq("id",req.user.id).select("id,role").single();
  if(error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({actor_id:req.user.id,action:"provider_activation",resource:"profiles",resource_id:req.user.id,details:{role:"provider"}});
  res.json({success:true,data,note:"Provider workspace enabled. Business verification, where required, remains a separate review."});
});

// Checkout intents are deliberately pending until a verified payment adapter confirms them.
app.post("/api/subscription-intents", async (req,res) => {
  const {data:existing}=await adminDb.from("subscriptions").select("id").eq("user_id",req.user.id).eq("plan","pro").eq("status","active").gt("ends_at",new Date().toISOString()).limit(1);
  if(existing?.length) return fail(res,409,"Your Pro membership is already active.");
  const {data,error}=await adminDb.from("subscriptions").insert({user_id:req.user.id,plan:"pro",status:"pending",provider_reference:null}).select("id,plan,status,created_at").single();
  if(error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({actor_id:req.user.id,action:"subscription_intent",resource:"subscriptions",resource_id:data.id,details:{plan:"pro",price_ngn:3000}});
  res.status(201).json({success:true,data,note:"Payment is not connected. Pro access is not active until a verified payment callback is received."});
});
app.post("/api/add-on-intents", async (req,res) => {
  if(!await hasActivePro(req.user.id)) return fail(res,403,"An active Pro membership is required before purchasing add-ons.");
  const prices={business_intelligence:20000,promotion_campaign:5000};
  const type=String(req.body.add_on_type||"");
  if(!Object.prototype.hasOwnProperty.call(prices,type)) return fail(res,400,"Unsupported add-on type.");
  const {data,error}=await adminDb.from("add_on_purchases").insert({user_id:req.user.id,add_on_type:type,amount:prices[type],status:"awaiting_payment"}).select("*").single();
  if(error) return fail(res,400,error.message);
  res.status(201).json({success:true,data,note:"Awaiting verified payment; no add-on has been activated."});
});
app.post("/api/promotion-campaigns", async (req,res) => {
  if(!await hasActivePro(req.user.id)) return fail(res,403,"An active Pro membership is required.");
  const body=cleanObject(req.body);
  const budget=body.budget==null||body.budget===""?null:Number(body.budget);
  if(budget!==null&&(!Number.isFinite(budget)||budget<=0)) return fail(res,400,"Campaign budget must be greater than zero.");
  const {data,error}=await adminDb.rpc("nb_create_promotion_campaign",{p_user_id:req.user.id,p_title:String(body.title||""),p_budget:budget,p_starts_at:body.starts_at||null,p_ends_at:body.ends_at||null});
  if(error) return fail(res,400,error.message);
  res.status(201).json({success:true,data,note:"Campaign saved as a draft using a paid promotion add-on. It is not live until reviewed and activated."});
});

app.post("/api/admin/payouts/:id/decision", adminOnly, async (req,res) => {
  const status=["approved","declined"].includes(req.body.status)?req.body.status:null;
  if(!status) return fail(res,400,"Payout review status must be approved or declined. Paid status can only follow a verified payout-provider callback.");
  const {data,error}=await adminDb.from("payout_requests").update({status}).eq("id",req.params.id).eq("status","pending_review").select("*").single();
  if(error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({actor_id:req.user.id,action:"payout_review",resource:"payout_requests",resource_id:data.id,details:{status}});
  res.json({success:true,data});
});

app.post("/api/disputes", async (req,res) => {
  const body=cleanObject(req.body);
  if(!body.subject) return fail(res,400,"A dispute subject is required.");
  if(!body.order_id&&!body.booking_id) return fail(res,400,"A related order or booking is required.");
  let participant=false;
  if(body.order_id){const {data}=await adminDb.from("orders").select("id,user_id,provider_id").eq("id",body.order_id).maybeSingle();participant=!!data&&[data.user_id,data.provider_id].includes(req.user.id);}
  if(body.booking_id){const {data}=await adminDb.from("bookings").select("id,user_id,provider_id").eq("id",body.booking_id).maybeSingle();participant=participant||(!!data&&[data.user_id,data.provider_id].includes(req.user.id));}
  if(!participant&&req.profile.role!=="admin") return fail(res,403,"Only a participant in the related order or booking may open a dispute.");
  const {data,error}=await adminDb.from("disputes").insert({user_id:req.user.id,order_id:body.order_id||null,booking_id:body.booking_id||null,subject:String(body.subject).slice(0,160),details:String(body.details||"").slice(0,5000),status:"open"}).select("*").single();
  if(error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({actor_id:req.user.id,action:"dispute_open",resource:"disputes",resource_id:data.id,details:{}});
  res.status(201).json({success:true,data});
});
app.post("/api/projects/:id/members", async (req,res) => {
  const memberId=String(req.body.user_id||"");
  if(!memberId) return fail(res,400,"A member account ID is required.");
  const {data:project,error:projectError}=await adminDb.from("projects").select("id,user_id").eq("id",req.params.id).single();
  if(projectError||!project) return fail(res,404,"Project not found.");
  if(project.user_id!==req.user.id&&req.profile.role!=="admin") return fail(res,403,"Only the project owner may invite collaborators.");
  const {data:member,error:memberError}=await adminDb.from("profiles").select("id").eq("id",memberId).maybeSingle();
  if(memberError||!member) return fail(res,404,"Member account not found.");
  const {data,error}=await adminDb.from("project_members").upsert({project_id:project.id,user_id:memberId,member_role:"collaborator"},{onConflict:"project_id,user_id"}).select("*").single();
  if(error) return fail(res,400,error.message);
  res.status(201).json({success:true,data});
});

app.post("/api/:table", async (req,res) => {
  const { table } = req.params;
  if (!TABLES.has(table) || ["profiles","wallet_accounts","wallet_ledger","audit_logs","platform_settings","orders","offers","bookings","arena_purchases","project_milestones","tracking_events","subscriptions","add_on_purchases","payout_requests","promotion_campaigns","project_members","disputes"].includes(table)) return fail(res,404,"Use the dedicated workflow for this resource.");
  const payload = cleanObject(req.body);
  payload.user_id = req.user.id;
  if (["business_profiles","service_listings"].includes(table) && req.profile.role!=="provider" && req.profile.role!=="admin") return fail(res,403,"Activate a Provider account before publishing provider records.");
  if (table === "service_listings") {
    if (!payload.title) return fail(res,400,"A service title is required.");
    if (payload.rate != null && (!Number.isFinite(Number(payload.rate)) || Number(payload.rate)<0)) return fail(res,400,"Service rate must be a valid non-negative amount.");
    payload.visibility="public"; payload.status="active";
  }
  if (table === "business_profiles" && !payload.business_name) return fail(res,400,"Business name is required.");
  if (table === "marketplace_requests") {
    if(!payload.title) return fail(res,400,"A request title is required.");
    for(const key of ["budget_min","budget_max"]) if(payload[key]!=null&&(!Number.isFinite(Number(payload[key]))||Number(payload[key])<0)) return fail(res,400,"Request budgets must be valid non-negative amounts.");
    if(payload.budget_min!=null&&payload.budget_max!=null&&Number(payload.budget_min)>Number(payload.budget_max)) return fail(res,400,"Minimum budget cannot exceed maximum budget.");
  }
  if(table==="projects"&&!payload.title) return fail(res,400,"A project title is required.");
  if(table==="arena_posts"&&!payload.title) return fail(res,400,"A creator post title is required.");
  if(table==="arena_experiences"&&(!payload.title||!Number.isFinite(Number(payload.price))||Number(payload.price)<0)) return fail(res,400,"An experience title and valid non-negative price are required.");
  if (["add_on_purchases","promotion_campaigns"].includes(table) && req.profile.role !== "admin" && !await hasActivePro(req.user.id)) return fail(res,403,"An active, unexpired Pro membership is required before purchasing add-ons or creating promotion campaigns.");
  if (table === "arena_purchases") payload.status = "awaiting_payment";
  if (table === "payout_requests") payload.status = "pending_review";
  if (table === "disputes") payload.status = "open";
  const { data,error } = await adminDb.from(table).insert(payload).select("*").single();
  if (error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({ actor_id:req.user.id, action:"create", resource:table, resource_id:data.id, details:{created:true} });
  res.status(201).json({success:true,data});
});

app.post("/api/arena/experiences/:id/publish", async (req,res) => {
  const {data:experience,error:readError}=await adminDb.from("arena_experiences").select("*").eq("id",req.params.id).single();
  if(readError || !experience) return fail(res,404,"Experience not found.");
  if(experience.user_id!==req.user.id && req.profile.role!=="admin") return fail(res,403,"Only the creator or an administrator may publish this experience.");
  if(!experience.title || !experience.description || Number(experience.price)<0) return fail(res,400,"Complete the experience details before publishing.");
  const {data,error}=await adminDb.from("arena_experiences").update({status:"published"}).eq("id",experience.id).select("*").single();
  if(error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({actor_id:req.user.id,action:"publish",resource:"arena_experiences",resource_id:experience.id,details:{}});
  res.json({success:true,data});
});
app.patch("/api/:table/:id", async (req,res) => {
  const { table,id } = req.params;
  if (!TABLES.has(table) || ["profiles","wallet_accounts","wallet_ledger","audit_logs","platform_settings","subscriptions","orders","offers","bookings","arena_purchases","project_milestones","tracking_events","disputes"].includes(table)) return fail(res,404,"Use an authorized workflow for this resource.");
  const editable={
    business_profiles:["business_name","category","description","location","contact_phone"],
    service_listings:["title","category","description","rate","rate_unit","location","status","visibility"],
    marketplace_requests:["title","category","description","budget_min","budget_max","location","deadline"],
    projects:["title","description","budget","status"],
    arena_posts:["title","body","media_url","visibility"],
    promotion_campaigns:["title","budget","starts_at","ends_at"]
  };
  if(!editable[table]) return fail(res,404,"This resource uses a dedicated workflow or is not editable.");
  const changes={};
  for(const key of editable[table]) if(Object.prototype.hasOwnProperty.call(req.body,key)) changes[key]=req.body[key];
  if(table==="service_listings" && changes.status && !["active","paused","archived"].includes(changes.status)) return fail(res,400,"Invalid listing status.");
  if(table==="service_listings" && changes.visibility && !["public","private"].includes(changes.visibility)) return fail(res,400,"Invalid listing visibility.");
  if(table==="arena_posts" && changes.visibility && !["public","private"].includes(changes.visibility)) return fail(res,400,"Invalid post visibility.");
  if (!Object.keys(changes).length) return fail(res,400,"No editable fields supplied.");
  let query = adminDb.from(table).update(changes).eq("id",id).select("*").single();
  if (OWNED.has(table) && req.profile.role !== "admin") query = query.eq("user_id",req.user.id);
  const { data,error } = await query;
  if (error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({ actor_id:req.user.id, action:"update", resource:table, resource_id:id, details:{fields:Object.keys(changes)} });
  res.json({success:true,data});
});

app.post("/api/marketplace_requests/:id/offers", async (req,res) => {
  const payload = cleanObject(req.body);
  const {data:request,error:requestError} = await adminDb.from("marketplace_requests").select("id,user_id,status").eq("id",req.params.id).single();
  if (requestError || !request) return fail(res,404,"Request not found.");
  if (request.user_id === req.user.id) return fail(res,400,"You cannot make an offer on your own request.");
  if (request.status !== "open") return fail(res,409,"This request is no longer accepting offers.");
  const amount = Number(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) return fail(res,400,"Offer amount must be greater than zero.");
  const { data,error } = await adminDb.from("offers").insert({
    user_id:req.user.id, request_id:request.id, amount,
    message:payload.message || null, delivery_days:payload.delivery_days ? Number(payload.delivery_days) : null,
    status:"pending"
  }).select("*").single();
  if (error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({actor_id:req.user.id,action:"offer_submit",resource:"offers",resource_id:data.id,details:{request_id:request.id}});
  res.status(201).json({success:true,data});
});
app.post("/api/offers/:id/accept", async (req,res) => {
  const {data,error}=await adminDb.rpc("nb_accept_offer",{p_offer_id:req.params.id,p_actor_id:req.user.id});
  if(error) return fail(res,400,error.message);
  res.json({success:true,data});
});
app.post("/api/orders/:id/decision", async (req,res) => {
  const next=String(req.body.status||"");
  if(!["in_progress","completed","cancelled"].includes(next)) return fail(res,400,"Invalid order transition.");
  const {data:order,error:readError}=await adminDb.from("orders").select("id,user_id,provider_id,status").eq("id",req.params.id).single();
  if(readError||!order) return fail(res,404,"Order not found.");
  const admin=req.profile.role==="admin", customer=order.user_id===req.user.id, provider=order.provider_id===req.user.id;
  if(!admin&&!customer&&!provider) return fail(res,403,"You are not a participant in this order.");
  if(next==="in_progress"&&!(provider&&order.status==="accepted")&&!admin) return fail(res,403,"Only the provider may start an accepted order.");
  if(next==="completed"&&!(provider&&order.status==="in_progress")&&!admin) return fail(res,403,"Only the provider may complete an in-progress order.");
  if(next==="cancelled"&&!(customer&&["accepted","in_progress"].includes(order.status))&&!admin) return fail(res,403,"Only the customer may cancel an open order.");
  const {data,error}=await adminDb.from("orders").update({status:next}).eq("id",order.id).select("*").single();
  if(error) return fail(res,400,error.message);
  await adminDb.from("tracking_events").insert({user_id:req.user.id,order_id:order.id,event_title:"Order status changed",event_detail:next,event_status:"recorded"});
  await adminDb.from("audit_logs").insert({actor_id:req.user.id,action:"order_status",resource:"orders",resource_id:order.id,details:{status:next}});
  res.json({success:true,data});
});

app.post("/api/bookings/create", async (req,res) => {
  const body=cleanObject(req.body);
  const {data:listing,error}=await adminDb.from("service_listings").select("id,user_id,rate,status,visibility").eq("id",body.listing_id).single();
  if(error || !listing || listing.status!=="active" || listing.visibility!=="public") return fail(res,404,"Active public service listing not found.");
  if(listing.user_id===req.user.id) return fail(res,400,"You cannot book your own listing.");
  const amount=listing.rate==null?null:Number(listing.rate);
  if(amount!=null && (!Number.isFinite(amount)||amount<0)) return fail(res,400,"The provider listing has an invalid rate.");
  const {data,error:insertError}=await adminDb.from("bookings").insert({
    user_id:req.user.id,provider_id:listing.user_id,listing_id:listing.id,
    requested_date:body.requested_date||null,details:body.details||null,quoted_amount:amount,status:"pending"
  }).select("*").single();
  if(insertError) return fail(res,400,insertError.message);
  res.status(201).json({success:true,data});
});
app.post("/api/bookings/:id/decision", async (req,res) => {
  const status = ["confirmed","declined","completed","cancelled"].includes(req.body.status) ? req.body.status : null;
  if (!status) return fail(res,400,"Invalid booking decision.");
  const {data,error}=await adminDb.rpc("nb_booking_decision",{p_booking_id:req.params.id,p_actor_id:req.user.id,p_status:status,p_is_admin:req.profile.role==="admin"});
  if(error) return fail(res,400,error.message);
  res.json({success:true,data});
});
app.post("/api/arena/purchase-intents", async (req,res) => {
  const experienceId=String(req.body.experience_id||"");
  const {data,error}=await adminDb.rpc("nb_create_arena_purchase_intent",{p_experience_id:experienceId,p_actor_id:req.user.id});
  if(error) return fail(res,400,error.message);
  res.status(201).json({success:true,data,note:"Awaiting verified payment. This is not a completed purchase."});
});
app.patch("/api/profile", async (req,res) => {
  const body=cleanObject(req.body);
  const allowed={};
  for(const k of ["display_name","phone"]) if(typeof body[k]==="string") allowed[k]=body[k];
  if(!Object.keys(allowed).length) return fail(res,400,"No supported profile fields supplied.");
  const {data,error}=await adminDb.from("profiles").update(allowed).eq("id",req.user.id).select("*").single();
  if(error) return fail(res,400,error.message);
  res.json({success:true,data});
});
app.post("/api/projects/:id/milestones", async (req,res) => {
  const payload = cleanObject(req.body);
  const {data:project,error:projectError}=await adminDb.from("projects").select("id,user_id").eq("id",req.params.id).single();
  if(projectError || !project) return fail(res,404,"Project not found.");
  if(project.user_id!==req.user.id && req.profile.role!=="admin") return fail(res,403,"Only the project owner can add milestones.");
  if(!payload.title) return fail(res,400,"Milestone title is required.");
  const {data,error}=await adminDb.from("project_milestones").insert({project_id:project.id,user_id:req.user.id,title:payload.title,due_date:payload.due_date||null,notes:payload.notes||null,status:"pending"}).select("*").single();
  if(error) return fail(res,400,error.message);
  res.status(201).json({success:true,data});
});
app.post("/api/tracking-events", async (req,res) => {
  const body=cleanObject(req.body);
  if(!body.order_id && !body.booking_id) return fail(res,400,"An order or booking reference is required.");
  let allowed=false;
  if(body.order_id){const {data}=await adminDb.from("orders").select("id,user_id,provider_id").eq("id",body.order_id).single();allowed=!!data&&[data.user_id,data.provider_id].includes(req.user.id);}
  if(body.booking_id){const {data}=await adminDb.from("bookings").select("id,user_id,provider_id").eq("id",body.booking_id).single();allowed=allowed||(!!data&&[data.user_id,data.provider_id].includes(req.user.id));}
  if(!allowed && req.profile.role!=="admin") return fail(res,403,"You are not a participant in this fulfilment record.");
  if(!body.event_title) return fail(res,400,"Event title is required.");
  const {data,error}=await adminDb.from("tracking_events").insert({user_id:req.user.id,order_id:body.order_id||null,booking_id:body.booking_id||null,event_title:body.event_title,event_detail:body.event_detail||null,event_status:"recorded"}).select("*").single();
  if(error) return fail(res,400,error.message);
  res.status(201).json({success:true,data});
});
app.post("/api/admin/:table", adminOnly, async (req,res) => {
  const {table}=req.params;
  if (!["platform_settings","subscriptions"].includes(table)) return fail(res,404,"Unsupported admin resource.");
  const {data,error}=await adminDb.from(table).insert(cleanObject(req.body)).select("*").single();
  if (error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({actor_id:req.user.id,action:"admin_create",resource:table,resource_id:data.id,details:{}});
  res.status(201).json({success:true,data});
});
app.patch("/api/admin/:table/:id", adminOnly, async (req,res) => {
  const {table,id}=req.params;
  const editable={
    profiles:["role"],
    business_profiles:["verification_status"],
    service_listings:["status","visibility"],
    marketplace_requests:["status"],
    offers:["status"],
    bookings:["status"],
    orders:["status"],
    disputes:["status"],
    arena_posts:["status","visibility"],
    arena_experiences:["status"],
    promotion_campaigns:["status"],
    platform_settings:["setting_value"]
  };
  if(!editable[table]) return fail(res,404,"Unsupported administrative resource.");
  const changes={};
  for(const k of editable[table]) if(Object.prototype.hasOwnProperty.call(req.body,k)) changes[k]=req.body[k];
  if(!Object.keys(changes).length) return fail(res,400,"No permitted fields supplied.");
  const allowedValues={
    profiles:{role:["member","provider","admin"]},
    business_profiles:{verification_status:["unverified","pending","verified","rejected"]},
    service_listings:{status:["active","paused","archived"],visibility:["public","private"]},
    marketplace_requests:{status:["open","matched","closed","cancelled"]},
    offers:{status:["pending","accepted","rejected"]},
    bookings:{status:["pending","confirmed","declined","completed","cancelled"]},
    orders:{status:["accepted","in_progress","completed","cancelled"]},
    disputes:{status:["open","reviewing","resolved","rejected"]},
    arena_posts:{status:["published","hidden","removed"],visibility:["public","private"]},
    arena_experiences:{status:["draft","published","archived"]},
    promotion_campaigns:{status:["draft","reviewing","scheduled","active","paused","completed","rejected"]}
  };
  for(const [field,value] of Object.entries(changes)) if(allowedValues[table]?.[field]&&!allowedValues[table][field].includes(value)) return fail(res,400,`Invalid ${field} value.`);
  const {data,error}=await adminDb.from(table).update(changes).eq("id",id).select("*").single();
  if(error) return fail(res,400,error.message);
  await adminDb.from("audit_logs").insert({actor_id:req.user.id,action:"admin_update",resource:table,resource_id:id,details:{fields:Object.keys(changes)}});
  res.json({success:true,data});
});
app.get("/api/admin/summary", adminOnly, async (req,res) => {
  const tables=["profiles","business_profiles","service_listings","marketplace_requests","offers","orders","bookings","projects","project_milestones","tracking_events","wallet_ledger","payout_requests","arena_posts","arena_experiences","arena_purchases","subscriptions","add_on_purchases","promotion_campaigns","disputes","payment_events","logistics_webhook_events"];
  const counts={};
  for (const t of tables) { const {count,error}=await adminDb.from(t).select("*",{count:"exact",head:true}); counts[t]=error?null:count; }
  res.json({success:true,counts});
});
app.get("/api/bi/summary", biOnly, async (req,res) => {
  const uid=req.user.id;
  const specs=[
    ["requests","marketplace_requests","user_id",["id","title","status","created_at","budget_min","budget_max"]],
    ["offers_sent","offers","user_id",["id","request_id","status","created_at","amount","delivery_days"]],
    ["bookings_customer","bookings","user_id",["id","status","created_at","quoted_amount","requested_date"]],
    ["bookings_provider","bookings","provider_id",["id","status","created_at","quoted_amount","requested_date"]],
    ["orders_customer","orders","user_id",["id","status","created_at","amount","provider_id"]],
    ["orders_provider","orders","provider_id",["id","status","created_at","amount","user_id"]],
    ["projects","projects","user_id",["id","title","status","created_at","budget"]]
  ];
  const summary={};
  for(const [key,table,owner,columns] of specs){
    const {data,error}=await adminDb.from(table).select(columns.join(",")).eq(owner,uid).order("created_at",{ascending:false}).limit(1000);
    if(error) return fail(res,400,`BI query failed for ${key}: ${error.message}`);
    const rows=data||[], by_status={};
    for(const row of rows){const st=row.status||"unspecified";by_status[st]=(by_status[st]||0)+1;}
    const amountKey=table==="projects"?"budget":table==="bookings"?"quoted_amount":table==="marketplace_requests"?"budget_max":table==="offers"||table==="orders"||table==="arena_purchases"?"amount":null;
    const total=amountKey?rows.reduce((n,r)=>n+(Number(r[amountKey])||0),0):null;
    summary[key]={total_records:rows.length,by_status,recorded_value_ngn:total,records:rows};
  }
  // Received offers are scoped only to requests owned by this account.
  const {data:requests,error:reqError}=await adminDb.from("marketplace_requests").select("id").eq("user_id",uid);
  if(reqError) return fail(res,400,"Could not calculate received offers.");
  const requestIds=(requests||[]).map(r=>r.id);
  if(requestIds.length){
    const {data,error}=await adminDb.from("offers").select("id,request_id,status,created_at,amount,delivery_days").in("request_id",requestIds).order("created_at",{ascending:false}).limit(1000);
    if(error) return fail(res,400,"Could not calculate received offers.");
    const rows=data||[], by_status={}; rows.forEach(r=>{const st=r.status||"unspecified";by_status[st]=(by_status[st]||0)+1;});
    summary.offers_received={total_records:rows.length,by_status,recorded_value_ngn:rows.reduce((n,r)=>n+(Number(r.amount)||0),0),records:rows};
  } else summary.offers_received={total_records:0,by_status:{},recorded_value_ngn:0,records:[]};
  const {data:experiences,error:experienceError}=await adminDb.from("arena_experiences").select("id").eq("user_id",uid);
  if(experienceError) return fail(res,400,"Could not calculate creator experience sales.");
  const experienceIds=(experiences||[]).map(e=>e.id);
  if(experienceIds.length){
    const {data,error}=await adminDb.from("arena_purchases").select("id,experience_id,status,created_at,amount").in("experience_id",experienceIds).order("created_at",{ascending:false}).limit(1000);
    if(error) return fail(res,400,"Could not calculate creator experience sales.");
    const rows=data||[], by_status={}; rows.forEach(r=>{const st=r.status||"unspecified";by_status[st]=(by_status[st]||0)+1;});
    summary.arena_creator_sales={total_records:rows.length,by_status,recorded_value_ngn:rows.reduce((n,r)=>n+(Number(r.amount)||0),0),records:rows};
  } else summary.arena_creator_sales={total_records:0,by_status:{},recorded_value_ngn:0,records:[]};
  const count=(key)=>summary[key]?.total_records||0;
  const acceptedOffers=(summary.offers_received?.by_status?.accepted||0);
  const completedBookings=(summary.bookings_provider?.by_status?.completed||0);
  const bookingRows=(summary.bookings_provider?.total_records||0);
  const orderRows=summary.orders_customer?.records||[];
  const requestCoverage=new Set((summary.offers_received?.records||[]).map(r=>r.request_id)).size;
  const metrics={
    request_to_offer_coverage_percent:count("requests")?Number((requestCoverage/count("requests")*100).toFixed(1)):null,
    received_offer_acceptance_percent:count("offers_received")?Number((acceptedOffers/count("offers_received")*100).toFixed(1)):null,
    provider_booking_completion_percent:bookingRows?Number((completedBookings/bookingRows*100).toFixed(1)):null,
    customer_orders_completed:orderRows.filter(r=>r.status==="completed").length,
    customer_orders_total:orderRows.length
  };
  res.json({success:true,summary,metrics,generated_at:new Date().toISOString(),scope:"Account-level records only. Values are sums of the listed record fields, not platform revenue or cash balances. Rates use the records currently available to this account."});
});

app.post("/api/wallet/payout-intents", async (req,res) => {
  const amount=Number(req.body.amount), destination=String(req.body.destination_label||"").trim().slice(0,160);
  if(!Number.isFinite(amount)||amount<=0) return fail(res,400,"Enter a valid payout amount greater than zero.");
  if(!destination) return fail(res,400,"A payout destination label is required.");
  const {data,error}=await adminDb.rpc("nb_request_payout",{p_user_id:req.user.id,p_amount:amount,p_destination:destination});
  if(error) return fail(res,400,error.message);
  res.status(201).json({success:true,data,note:"Payout request submitted for review. No money has been transferred."});
});

app.get("/api/wallet/summary", async (req,res) => {
  const [{data:account,error:accountError},{data:entries,error:entriesError},{data:payouts,error:payoutError}]=await Promise.all([
    adminDb.from("wallet_accounts").select("currency,created_at").eq("user_id",req.user.id).maybeSingle(),
    adminDb.from("wallet_ledger").select("id,entry_type,amount,currency,reference,description,status,created_at").eq("user_id",req.user.id).order("created_at",{ascending:false}).limit(100),
    adminDb.from("payout_requests").select("id,amount,destination_label,status,created_at").eq("user_id",req.user.id).order("created_at",{ascending:false}).limit(50)
  ]);
  if(accountError||entriesError||payoutError) return fail(res,400,"Wallet records could not be loaded.");
  const confirmed=(entries||[]).filter(e=>e.status==="confirmed").reduce((sum,e)=>sum+((['credit','earning','refund'].includes(e.entry_type)?1:-1)*Number(e.amount||0)),0);
  const reserved=(payouts||[]).filter(p=>['pending_review','approved'].includes(p.status)).reduce((sum,p)=>sum+Number(p.amount||0),0);
  const available=Math.max(0,confirmed-reserved);
  res.json({success:true,account:{...(account||{currency:"NGN"}),available_balance:available},entries:entries||[],payouts:payouts||[],note:"Balance is calculated from confirmed ledger credits/debits less pending or approved payout requests. This interface does not custody funds."});
});

app.use((err,req,res,next)=>{ console.error(err); res.status(500).json({success:false,error:"Unexpected server error."}); });
const port=process.env.PORT || 10000;
app.listen(port,()=>console.log(`NEEDBRIDGE API listening on ${port}`));
