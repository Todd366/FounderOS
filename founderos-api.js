(() => {
  "use strict";
  const API_KEY = "founderos_api_base_v1", TOKEN_KEY = "founderos_session_v1", LOCAL_DOCS_KEY = "founderos_local_documents_v1";
  const $ = (s, r = document) => r.querySelector(s);
  let token = sessionStorage.getItem(TOKEN_KEY) || "", busy = false;
  const base = () => (window.FOUNDEROS_API_BASE || document.querySelector('meta[name="founderos-api-base"]')?.content || localStorage.getItem(API_KEY) || ((location.hostname === "localhost" || location.hostname === "127.0.0.1") ? "http://localhost:4000" : location.origin)).replace(/\/+$/, "");
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  function notifyStatus(text, tone) {
    const el = $("#founderosConnectionStatus");
    if (el) { el.textContent = text; el.dataset.tone = tone || "neutral"; }
  }
  function gate(show, message) {
    $("#founderosAuthGate").hidden = !show;
    $("#founderosAppShell").hidden = show;
    if (message) $("#founderosAuthMessage").textContent = message;
  }
  function validateBase(value) {
    let u;
    try { u = new URL(value); } catch { throw new Error("Enter the full API address, including https://."); }
    if (u.protocol !== "https:" && !["localhost","127.0.0.1"].includes(u.hostname)) throw new Error("The API must use HTTPS outside local development.");
    if (u.username || u.password || u.search || u.hash) throw new Error("The API address cannot contain credentials, query parameters or fragments.");
    return u.origin + u.pathname.replace(/\/+$/, "");
  }
  async function api(path, opts) {
    opts = opts || {};
    if (!base()) throw new Error("Set the FounderOS API address before signing in.");
    const headers = { Accept:"application/json", ...(opts.headers||{}) };
    if (opts.body !== undefined) headers["Content-Type"] = opts.raw ? "application/octet-stream" : "application/json";
    if (opts.auth !== false && token) headers.Authorization = "Bearer " + token;
    let response;
    try {
      response = await fetch(base() + path, { method:opts.method || "GET", headers, body:opts.body === undefined ? undefined : (opts.raw ? opts.body : JSON.stringify(opts.body)), cache:"no-store", credentials:"omit" });
    } catch { throw new Error("FounderOS API is unreachable. Check the API address, deployment and CORS configuration."); }
    if (response.status === 204) return null;
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && opts.auth !== false) signOut("Your session expired. Sign in again.");
      throw new Error(data.error || ("Request failed (" + response.status + ")."));
    }
    return data;
  }
  function signOut(message) {
    token = ""; sessionStorage.removeItem(TOKEN_KEY);
    gate(true, message || "You have signed out.");
    notifyStatus("Signed out", "neutral");
  }
  function setMode(mode) {
    const reg = mode === "register";
    $("#founderosAuthForm").dataset.mode = mode;
    $("#founderosAuthTitle").textContent = reg ? "Create your FounderOS account" : "Sign in to FounderOS";
    $("#founderosDisplayNameField").hidden = !reg;
    $("#founderosPasswordHint").hidden = !reg;
    $("#founderosPassword").setAttribute("aria-describedby", reg ? "founderosPasswordHint" : "");
    $("#founderosPassword").autocomplete = reg ? "new-password" : "current-password";
    $("#founderosPassword").minLength = reg ? 12 : 1;
    $("#founderosPassword").type = "password";
    $("#founderosPasswordToggle").textContent = "Show";
    $("#founderosPasswordToggle").setAttribute("aria-pressed", "false");
    $("#founderosAuthSubmit").textContent = reg ? "Create account" : "Sign in";
    $("#founderosDisplayName").required = reg;
    $("#founderosModeLogin").classList.toggle("active", !reg);
    $("#founderosModeRegister").classList.toggle("active", reg);
    $("#founderosAuthMessage").textContent = "Server-backed records are not merged with browser-only records automatically.";
  }
  function installShell() {
    const css = document.createElement("style");
    css.textContent = "#founderosAuthGate{position:fixed;inset:0;z-index:1000;background:#F3F6FA;display:grid;place-items:center;padding:20px;overflow:auto}#founderosAuthGate[hidden],#founderosAppShell[hidden]{display:none!important}.fo-auth-card{width:min(100%,470px);background:#fff;border:1px solid #E4EAF1;border-radius:16px;padding:28px;box-shadow:0 16px 55px #0B1F3A18}.fo-auth-brand{font-size:25px;font-weight:850;color:#0B1F3A;margin-bottom:5px}.fo-auth-brand span{color:#2F80ED}.fo-auth-copy{color:#718096;font-size:12px;line-height:1.6;margin-bottom:20px}.fo-auth-tabs{display:flex;gap:8px;margin:16px 0}.fo-auth-tabs button{flex:1;border:1px solid #E4EAF1;background:#F3F6FA;border-radius:8px;padding:10px;color:#172B45}.fo-auth-tabs button.active{background:#EAF2FC;border-color:#2F80ED;color:#2F80ED;font-weight:700}.fo-auth-field{display:flex;flex-direction:column;gap:7px;margin:13px 0}.fo-auth-field label{font-size:11px;font-weight:700;color:#718096}.fo-auth-field input{width:100%;padding:12px;border:1px solid #D9E2EC;border-radius:8px}.fo-auth-password-row{display:flex;gap:8px}.fo-auth-password-row input{min-width:0;flex:1}.fo-auth-password-row button,.fo-auth-api-help{border:1px solid #D9E2EC;background:#F8FAFC;color:#172B45;border-radius:8px;padding:0 12px;font-size:12px}.fo-auth-api-help{padding:8px 10px}.fo-auth-api-note{color:#718096;font-size:11px;line-height:1.5;margin-top:5px}.fo-auth-api-note[data-tone=success]{color:#08764D}.fo-auth-api-note[data-tone=pending]{color:#805600}#founderosAuthForm button:focus-visible,#founderosAuthForm input:focus-visible{outline:3px solid #56CCF2;outline-offset:2px}.fo-auth-submit{width:100%;border:0;border-radius:8px;background:#2F80ED;color:#fff;padding:13px;font-weight:700;margin-top:8px}.fo-auth-message{min-height:35px;color:#53657A;font-size:11px;line-height:1.5;margin:12px 0}.fo-auth-warning{padding:11px;border-radius:8px;background:#FFF4DF;color:#805600;font-size:11px;line-height:1.5;margin-top:14px}#founderosConnectionStatus{font-size:10px;color:#718096;padding:7px 9px;border-radius:7px;background:#F3F6FA}#founderosConnectionStatus[data-tone=success]{color:#08764D;background:#E8F7F0}#founderosConnectionStatus[data-tone=pending]{color:#805600;background:#FFF4DF}#founderosUserLabel{font-size:11px;color:#53657A;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}@media(max-width:650px){.fo-auth-card{padding:21px}.top-right #founderosUserLabel{display:none}}";
    document.head.appendChild(css);
    const gateEl = document.createElement("section");
    gateEl.id = "founderosAuthGate";
    gateEl.innerHTML = '<div class="fo-auth-card"><div class="fo-auth-brand">FOUNDER<span>OS</span></div><div class="fo-auth-copy">Secure, multi-business founder workspace. Sign in to load records from the configured FounderOS API.</div><h2 id="founderosAuthTitle" style="font-size:18px;color:#172B45">Sign in to FounderOS</h2><div class="fo-auth-tabs"><button type="button" id="founderosModeLogin" class="active">Sign in</button><button type="button" id="founderosModeRegister">Create account</button></div><form id="founderosAuthForm" data-mode="login"><details class="fo-auth-api-settings" id="founderosApiSettings"><summary class="fo-auth-api-help">Connection status</summary><div class="fo-auth-api-note">The server address is supplied by the FounderOS deployment. No server address needs to be entered here.</div><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px"><button type="button" id="founderosTestConnection" class="fo-auth-api-help">Test connection</button><span id="founderosApiTestStatus" class="fo-auth-api-note" role="status" aria-live="polite">Connection not tested</span></div></details><div class="fo-auth-field" id="founderosDisplayNameField" hidden><label for="founderosDisplayName">Display name</label><input id="founderosDisplayName" maxlength="120" autocomplete="name"></div><div class="fo-auth-field"><label for="founderosEmail">Email address</label><input id="founderosEmail" type="email" maxlength="254" required autocomplete="username"></div><div class="fo-auth-field"><label for="founderosPassword">Password</label><div class="fo-auth-password-row"><input id="founderosPassword" type="password" minlength="1" maxlength="128" required autocomplete="current-password" aria-describedby=""><button type="button" id="founderosPasswordToggle" aria-controls="founderosPassword" aria-pressed="false">Show</button></div><div class="fo-auth-api-note" id="founderosPasswordHint" hidden>Use at least 12 characters for a new account. Existing account passwords are accepted using their original length.</div></div><div class="fo-auth-message" id="founderosAuthMessage" role="status" aria-live="polite">Your records are loaded from the authenticated FounderOS server.</div><button class="fo-auth-submit" id="founderosAuthSubmit" type="submit">Sign in</button></form><div class="fo-auth-warning">Existing browser-only records are not automatically uploaded or merged. The metadata backup excludes document file blobs stored in IndexedDB. Never use an untrusted API address.</div><button type="button" id="founderosLocalBackup" class="btn secondary" style="width:100%;margin-top:12px">Download browser metadata backup (document files excluded)</button><button type="button" id="founderosReturnLocal" class="btn secondary" style="width:100%;margin-top:8px">Return to browser-local workspace</button></div>';
    document.body.appendChild(gateEl);
    const right = $(".top-right");
    if (right) {
      const status = document.createElement("span"); status.id = "founderosConnectionStatus"; status.textContent = "Not connected";
      const user = document.createElement("span"); user.id = "founderosUserLabel";
      const out = document.createElement("button"); out.id = "founderosSignOut"; out.className = "btn secondary small"; out.type = "button"; out.textContent = "Sign out";
      right.prepend(status, user, out);
    }
    $("#founderosReturnLocal").addEventListener("click", () => location.reload());
    $("#founderosModeLogin").addEventListener("click", () => setMode("login"));
    $("#founderosModeRegister").addEventListener("click", () => setMode("register"));
    $("#founderosTestConnection").addEventListener("click", async () => {
      const button = $("#founderosTestConnection"), status = $("#founderosApiTestStatus");
      let endpoint;
      try { endpoint = validateBase(base()); }
      catch (error) { status.textContent = error.message; status.dataset.tone = "pending"; return; }
      button.disabled = true; button.textContent = "Testing…"; status.textContent = "Checking API readiness…"; status.dataset.tone = "neutral";
      try {
        let response;
        try { response = await fetch(endpoint + "/health/ready", { method:"GET", headers:{Accept:"application/json"}, cache:"no-store", credentials:"omit" }); }
        catch { throw new Error("Could not reach the API. Check the server address, HTTPS certificate and allowed browser origin (CORS)."); }
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.status !== "ready") throw new Error(result.error || "API is reachable but not ready (" + response.status + "). Check database and required document-scanner health.");
        localStorage.setItem(API_KEY, endpoint); status.textContent = "Connected and ready"; status.dataset.tone = "success"; notifyStatus("API ready", "success");
      } catch (error) { status.textContent = error.message || "Connection failed. Check the address and server."; status.dataset.tone = "pending"; notifyStatus("Connection test failed", "pending"); }
      finally { button.disabled = false; button.textContent = "Test connection"; }
    });
    $("#founderosPasswordToggle").addEventListener("click", () => {
      const input = $("#founderosPassword"), reveal = input.type === "password";
      input.type = reveal ? "text" : "password";
      $("#founderosPasswordToggle").textContent = reveal ? "Hide" : "Show";
      $("#founderosPasswordToggle").setAttribute("aria-pressed", String(reveal));
      input.focus();
    });
    $("#teamMembersList").addEventListener("click", event => {
      const button = event.target.closest("[data-member-role-user]");
      if (button) window.updateTeamMemberRole(button.dataset.memberRoleUser);
      const removeButton = event.target.closest("[data-member-remove-user]");
      if (removeButton) window.removeTeamMember(removeButton.dataset.memberRemoveUser);
    });
    $("#founderosSignOut").addEventListener("click", async () => {
      if (!token) return signOut();
      try {
        await api("/api/auth/logout", { method: "POST" });
        signOut("You have signed out. All active sessions for this account have been revoked.");
      } catch (error) {
        signOut("Signed out on this device. Server-side revocation could not be confirmed; use account security controls if this was a suspected compromise.");
        notifyStatus("Server-side sign-out unconfirmed", "pending");
      }
    });
    $("#founderosAuthForm").addEventListener("submit", async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      const button = $("#founderosAuthSubmit");
      const mode = event.currentTarget.dataset.mode;
      button.disabled = true;
      button.textContent = "Connecting…";
      try {
        localStorage.setItem(API_KEY, validateBase(base()));
        const body = { email: $("#founderosEmail").value.trim(), password: $("#founderosPassword").value };
        if (mode === "register") body.displayName = $("#founderosDisplayName").value.trim();
        const result = await api(mode === "register" ? "/api/auth/register" : "/api/auth/login", { method: "POST", body, auth: false });
        token = result.token;
        sessionStorage.setItem(TOKEN_KEY, token);
        $("#founderosUserLabel").textContent = result.user.display_name || result.user.email;
        gate(false);
        await loadWorkspace();
        $("#founderosPassword").value = "";
      } catch (error) {
        token = "";
        sessionStorage.removeItem(TOKEN_KEY);
        gate(true, error.message);
        $("#founderosAuthMessage").textContent = error.message;
      } finally {
        busy = false;
        button.disabled = false;
        button.textContent = mode === "register" ? "Create account" : "Sign in";
      }
    });
    $("#passwordChangeForm").addEventListener("submit", async event => {
      event.preventDefault();
      const form = event.currentTarget, currentPassword = $("#currentAccountPassword").value, newPassword = $("#newAccountPassword").value, confirmation = $("#confirmAccountPassword").value, status = $("#passwordChangeStatus"), button = form.querySelector("button[type=submit]");
      if (newPassword !== confirmation) { status.textContent = "The new password confirmation does not match."; $("#confirmAccountPassword").focus(); return; }
      if (newPassword.length < 12) { status.textContent = "Use at least 12 characters for the new password."; $("#newAccountPassword").focus(); return; }
      if (busy) return;
      busy = true; button.disabled = true; button.textContent = "Updating…"; status.textContent = "Verifying your current password…";
      try {
        await api("/api/auth/password", { method:"POST", body:{ currentPassword, newPassword } });
        form.reset(); status.textContent = "Password changed. Sign in again with your new password.";
        signOut("Your password was changed. Sign in again with the new password.");
      } catch (error) { status.textContent = error.message || "Password change failed."; }
      finally { busy = false; button.disabled = false; button.textContent = "Change password and sign out"; }
    });
    $("#founderosLocalBackup").addEventListener("click", () => {
      let old = {};
      let localDocuments = {};
      try { old = JSON.parse(localStorage.getItem("founderos_multibusiness_v1") || "{}"); } catch {}
      try { localDocuments = JSON.parse(localStorage.getItem(LOCAL_DOCS_KEY) || "{}"); } catch {}
      const url = URL.createObjectURL(new Blob([JSON.stringify({legacyBrowserData:old,localDocumentMetadata:localDocuments},null,2)],{type:"application/json"}));
      const a = document.createElement("a"); a.href = url; a.download = "founderos-browser-local-backup.json"; a.click(); URL.revokeObjectURL(url);
    });
  }
  const num = (v, fallback) => Number.isFinite(Number(v)) ? Number(v) : (fallback || 0);
  function centsOf(value) {
    const raw = String(value ?? "").trim();
    if (!/^\d{1,16}(?:\.\d{1,2})?$/.test(raw)) throw new Error("Enter a valid amount with no more than two decimal places.");
    const parts = raw.split(".");
    return BigInt(parts[0]) * 100n + BigInt((parts[1] || "").padEnd(2, "0"));
  }
  function decimalOfCents(cents) {
    return String(cents / 100n) + "." + String(cents % 100n).padStart(2, "0");
  }
  function normalizedAmount(value) {
    const cents = centsOf(value);
    if (cents <= 0n) throw new Error("Amount must be greater than zero.");
    return decimalOfCents(cents);
  }
  function taxForAmount(amount, rate) {
    const raw = String(rate ?? "0");
    if (!/^\d{1,3}(?:\.\d{1,4})?$/.test(raw)) throw new Error("Invalid tax rate.");
    const parts = raw.split(".");
    const scaledRate = BigInt(parts[0]) * 10000n + BigInt((parts[1] || "").padEnd(4, "0"));
    return decimalOfCents((centsOf(amount) * scaledRate + 500000n) / 1000000n);
  }
  function mapBusiness(b) {
    return {id:b.id,name:b.name,type:b.business_type||"Other",legal:b.legal_structure||"Other",legalName:b.legal_name||"",registration:b.registration_number||"",email:b.email||"",phone:b.phone||"",currency:b.currency,vatRegistered:b.vat_registered?"yes":"no",vatRate:num(b.vat_rate,14),taxRate:num(b.income_tax_rate,10),status:({active:"Active",planning:"Planning",paused:"Paused",closed:"Closed"})[b.status]||b.status,logoDataUrl:b.logo_data_url||"",invoiceTemplateId:b.invoice_template_id||"classic",quotationTemplateId:b.quotation_template_id||"classic",role:b.role};
  }
  async function loadWorkspace() {
    notifyStatus("Synchronizing workspace…","pending");
    const results = await Promise.all([api("/api/auth/me"),api("/api/businesses"),api("/api/tasks"),api("/api/events"),api("/api/preferences")]);
    const me=results[0].user, businesses=(results[1].businesses||[]).map(mapBusiness);
    $("#founderosUserLabel").textContent=me.display_name||me.email;
    const clients=[],projects=[],invoices=[],quotations=[],expenses=[],income=[],documents=[],catalogItems=[],documentAudit=[],documentRequirements={},members={},invitations={},auditEvents={};
    for (let offset=0; offset<businesses.length; offset+=3) {
      await Promise.all(businesses.slice(offset,offset+3).map(async b => {
      const id=encodeURIComponent(b.id);
      const r=await Promise.all([api("/api/businesses/"+id+"/clients"),api("/api/businesses/"+id+"/projects"),api("/api/businesses/"+id+"/invoices"),api("/api/businesses/"+id+"/transactions"),api("/api/businesses/"+id+"/documents"),api("/api/businesses/"+id+"/document-requirements"),api("/api/businesses/"+id+"/audit-events?limit=100").catch(()=>({events:[]})),api("/api/businesses/"+id+"/members").catch(()=>({members:[]})),api("/api/businesses/"+id+"/invitations").catch(()=>({invitations:[]})),api("/api/businesses/"+id+"/catalog").catch(()=>({items:[]})),api("/api/businesses/"+id+"/quotations").catch(()=>({quotations:[]}))]);
      (r[0].clients||[]).forEach(x=>clients.push({id:x.id,businessId:b.id,name:x.name,email:x.email||"",phone:x.phone||"",contact:x.contact_label||x.email||x.phone||"",project:x.relationship||"",clientNumber:x.client_number||"",companyName:x.company_name||"",billingAddress:x.billing_address||"",physicalAddress:x.physical_address||"",taxIdentifier:x.tax_identifier||"",preferredCurrency:x.preferred_currency||"",paymentTermsDays:num(x.payment_terms_days,30),notes:x.notes||"",status:x.status||"active"}));
      (r[9].items||[]).forEach(x=>catalogItems.push({id:x.id,businessId:b.id,itemType:x.item_type,name:x.name,sku:x.sku||"",description:x.description||"",currency:x.currency,unitPrice:num(x.unit_price),unitLabel:x.unit_label||"unit",isAvailable:x.is_available,trackStock:x.track_stock,stockQuantity:x.stock_quantity===null?null:num(x.stock_quantity),status:x.status,discounts:(x.discounts||[]).map(d=>({id:d.id,name:d.name,discountType:d.discount_type,discountValue:num(d.discount_value),currency:d.currency,startsOn:d.starts_on,endsOn:d.ends_on,code:d.code,isActive:d.is_active,maxRedemptions:d.max_redemptions}))}));
       (r[10].quotations||[]).forEach(x=>quotations.push({id:x.id,businessId:b.id,number:x.quote_number,clientId:x.client_id||"",client:x.client_name,amount:num(x.subtotal),taxAmount:num(x.tax_amount),currency:x.currency,date:String(x.issued_on).slice(0,10),validUntil:String(x.valid_until).slice(0,10),description:x.description||"",templateId:x.template_id||"classic",status:({draft:"Draft",sent:"Sent",accepted:"Accepted",declined:"Declined",expired:"Expired",converted:"Converted"})[x.status]||x.status,convertedInvoiceId:x.converted_invoice_id||""}));
      (r[1].projects||[]).forEach(x=>projects.push({id:x.id,businessId:b.id,name:x.name,client:x.client_label||x.client_name||"",deadline:x.due_date?String(x.due_date).slice(0,10):"",status:({planning:"Planning",active:"Active",on_hold:"On Hold",completed:"Completed",cancelled:"Cancelled"})[x.status]||x.status}));
      (r[2].invoices||[]).forEach(x=>{const paid=num(x.paid_amount,0),sub=num(x.subtotal,0),tax=num(x.tax_amount,0),subText=String(x.subtotal||"0.00"),taxText=String(x.tax_amount||"0.00"),paidText=String(x.paid_amount||"0.00"),remaining=decimalOfCents(centsOf(subText)+centsOf(taxText)-centsOf(paidText));invoices.push({id:x.id,businessId:b.id,clientId:x.client_id||"",number:x.invoice_number,client:x.client_name||"Client",amount:sub,taxAmount:tax,totalAmount:sub+tax,paidAmount:paid,amountDecimal:subText,taxAmountDecimal:taxText,paidAmountDecimal:paidText,remainingAmount:remaining,currency:x.currency,date:String(x.issued_on||x.created_at||"").slice(0,10),dueDate:String(x.due_on||"").slice(0,10),status:x.status==="paid"?"Paid":x.status==="void"?"Void":x.status==="overdue"?"Overdue":x.status==="partially_paid"?"Partially Paid":"Pending",vat:x.vat_applicable?"yes":"no",description:x.description||"",evidenceTransactionIds:x.evidence_transaction_ids||[],payments:(x.payments||[]).map(p=>({id:p.id,amount:String(p.amount),currency:p.currency,paidOn:String(p.paid_on||"").slice(0,10),paymentReference:p.payment_reference||"",evidenceTransactionId:p.evidence_transaction_id||"",createdAt:p.created_at||""}))});});
      (r[3].transactions||[]).forEach(x=>{const item={id:x.id,businessId:b.id,description:x.description,category:x.category||"Other",amount:num(x.amount),amountDecimal:String(x.amount),currency:x.currency,date:String(x.occurred_on).slice(0,10),vat:x.vat_included?"yes":"no",type:x.transaction_type==="owner_drawing"?"Owner Drawing":"Business Expense",verificationStatus:x.review_status,transactionType:x.transaction_type};if(x.transaction_type==="income")income.push(item);if(["expense","owner_drawing"].includes(x.transaction_type))expenses.push(item);});
      (r[4].documents||[]).forEach(x=>documents.push({
        id:x.id,businessId:b.id,name:x.name,category:x.category,type:x.document_type,
        issueDate:x.issue_date?String(x.issue_date).slice(0,10):"",expiryDate:x.expiry_date?String(x.expiry_date).slice(0,10):"",
        issuingAuthority:x.issuing_authority||"",status:({active:"Active",draft:"Draft",archived:"Archived"})[x.status]||x.status,
        verificationStatus:({unverified:"Unverified",verified:"Verified",rejected:"Rejected"})[x.verification_status]||x.verification_status,
        source:({uploaded_file:"Uploaded file",email_evidence:"Email evidence",generated_report:"Generated report",other:"Other"})[x.source]||x.source,
        sourceProvider:x.source_provider?x.source_provider[0].toUpperCase()+x.source_provider.slice(1):"",
        extractionStatus:({pending_review:"Pending review",extracted:"Extracted",verified:"Verified",rejected:"Rejected",failed:"Failed"})[x.extraction_status]||"",
        sourceMessageId:x.source_message_id||"",sourceEmailLink:x.source_email_link||"",notes:x.notes||"",
        fileName:x.original_file_name||"",mimeType:x.mime_type||"",fileSize:num(x.byte_size,0),
        currentVersion:num(x.current_version,1),versions:x.versions||[],scanStatus:x.scan_status||"not_scanned",scannedAt:x.scanned_at||null,scanEngine:x.scan_engine||null,canVerify:x.can_verify===true,createdAt:x.created_at,updatedAt:x.updated_at
      }));
      documentRequirements[b.id]=r[5].requirements||[];
      auditEvents[b.id]=r[6].events||[];
      members[b.id]=r[7].members||[];
      invitations[b.id]=r[8].invitations||[];
      (r[6].events||[]).filter(x=>x.entity_type==="business_document"||String(x.event_type).startsWith("document.")).forEach(x=>documentAudit.push({
        id:x.id,businessId:b.id,documentId:x.entity_id,documentName:x.metadata?.name||x.metadata?.file_name||"",
        action:x.event_type,actor:x.actor_name||x.actor_email||"Authorized user",details:JSON.stringify(x.metadata||{}),at:x.occurred_at
      }));

      }));
    }
    const taskRows=results[2].tasks||[],eventRows=results[3].events||[],prefs=results[4].preferences||{};
    db.businesses=businesses; db.clients=clients; db.catalogItems=catalogItems; db.projects=projects; db.invoices=invoices; db.quotations=quotations; db.expenses=expenses; db.income=income; db.documents=documents; db.documentAudit=documentAudit; db.documentRequirements=documentRequirements; db.members=members; db.invitations=invitations; db.auditEvents=auditEvents;
    db.tasks=taskRows.map(x=>({id:x.id,workspace:x.workspace,businessId:x.business_id,title:x.title,category:x.category,priority:x.priority,date:x.due_date?String(x.due_date).slice(0,10):"",done:x.is_done}));
    db.currentUserId=results[0].user.id;db.events=eventRows.map(x=>({id:x.id,businessId:x.business_id,ownerUserId:x.owner_user_id,title:x.title,category:x.category,day:x.day_name,start:String(x.starts_at).slice(0,5),end:String(x.ends_at).slice(0,5)}));
    db.settings={...db.settings,founderName:prefs.founderName||me.display_name||"",defaultCurrency:prefs.defaultCurrency||"BWP",exchangeRate:num(prefs.exchangeRate,0)};
    if(db.selectedBusiness!=="all"&&!businesses.some(x=>x.id===db.selectedBusiness))db.selectedBusiness="all";
    window.render(); if(window.renderTeam)window.renderTeam(); if(window.renderAuditTrail)window.renderAuditTrail(); window.loadGlobalSettings();
    notifyStatus("Connected · "+businesses.length+" business workspace(s)","success");
  }
  window.loadWorkspace=loadWorkspace;
  window.openBusinessPdfTemplate=function(id){
     const doc=db.documents.find(x=>x.businessId===id&&x.type==="Invoice / quotation PDF template"&&x.status!=="Archived");
     if(!doc)return notify("No custom PDF template is saved for this business.");
     downloadDocumentFile(doc.id).catch(err=>notify(err.message));
   };
   window.setQuotationStatus=async function(id,status){
     const q=db.quotations.find(x=>x.id===id);if(!q)return;
     const map={Draft:"draft",Sent:"sent",Accepted:"accepted",Declined:"declined",Expired:"expired"};
     if(!map[status])return;
     try{await api("/api/businesses/"+encodeURIComponent(q.businessId)+"/quotations/"+encodeURIComponent(id),{method:"PATCH",body:{status:map[status]}});await loadWorkspace();notify("Quotation status updated.");}catch(err){notify(err.message);}
   };
   window.convertQuotationToInvoice=async function(id){
     const q=db.quotations.find(x=>x.id===id);if(!q||q.status==="Converted")return;
     if(q.status!=="Accepted"&&!confirm("This quotation is not marked Accepted. Convert it to an invoice anyway?"))return;
     const client=db.clients.find(x=>x.id===q.clientId),amount=normalizedAmount(q.amount),tax=normalizedAmount(q.taxAmount||0);
     try{
       const d=new Date();d.setDate(d.getDate()+num(client?.paymentTermsDays,30));
       const created=await api("/api/businesses/"+encodeURIComponent(q.businessId)+"/invoices",{method:"POST",body:{clientId:q.clientId||undefined,clientName:q.client,currency:q.currency,subtotal:amount,taxAmount:tax,issuedOn:new Date().toISOString().slice(0,10),dueOn:d.toISOString().slice(0,10),description:q.description||"",vatApplicable:Number(tax)>0,status:"issued"}});
       await api("/api/businesses/"+encodeURIComponent(q.businessId)+"/quotations/"+encodeURIComponent(id),{method:"PATCH",body:{status:"converted",convertedInvoiceId:created.invoice.id}});
       await loadWorkspace();notify("Quotation converted into invoice "+created.invoice.invoice_number+".");
     }catch(err){notify("Quotation conversion: "+err.message);}
   };
   window.editClient=function(id){
    const item=db.clients.find(x=>x.id===id);if(!item)return;
    window.showModal("clientModal");
    const form=$("#clientForm");form.elements.id.value=item.id;form.elements.businessId.value=item.businessId;form.elements.name.value=item.name;form.elements.contact.value=item.contact||"";form.elements.email.value=item.email||"";form.elements.phone.value=item.phone||"";form.elements.companyName.value=item.companyName||"";form.elements.project.value=item.project||"";form.elements.preferredCurrency.value=item.preferredCurrency||"";form.elements.paymentTermsDays.value=item.paymentTermsDays??30;form.elements.taxIdentifier.value=item.taxIdentifier||"";form.elements.status.value=item.status||"active";form.elements.billingAddress.value=item.billingAddress||"";form.elements.physicalAddress.value=item.physicalAddress||"";form.elements.notes.value=item.notes||"";
    $("#clientModalTitle").textContent="Edit Client";
  };
  const localOpenClientProfile=window.openClientProfile;
  window.openClientProfile=async function(id){
    const localOpen=localOpenClientProfile;
    const client=db.clients.find(x=>x.id===id);if(!client)return;
    try{
      const data=await api("/api/businesses/"+encodeURIComponent(client.businessId)+"/clients/"+encodeURIComponent(id)+"/profile");
      Object.assign(client,{clientNumber:data.client.client_number||"",companyName:data.client.company_name||"",billingAddress:data.client.billing_address||"",physicalAddress:data.client.physical_address||"",taxIdentifier:data.client.tax_identifier||"",preferredCurrency:data.client.preferred_currency||"",paymentTermsDays:num(data.client.payment_terms_days,30),notes:data.client.notes||"",status:data.client.status||"active"});
      const existing=db.invoices.filter(x=>x.businessId===client.businessId&&x.clientId===id);
      const mapped=(data.invoices||[]).map(x=>({id:x.id,businessId:client.businessId,clientId:id,number:x.invoice_number,client:client.name,amount:num(x.subtotal),taxAmount:num(x.tax_amount),totalAmount:num(x.total_amount),paidAmount:num(x.paid_amount),remainingAmount:num(x.remaining_amount),currency:x.currency,date:String(x.issued_on||x.created_at||"").slice(0,10),dueDate:String(x.due_on||"").slice(0,10),status:x.computed_status==="paid"?"Paid":x.computed_status==="overdue"?"Overdue":x.computed_status==="partially_paid"?"Partially Paid":x.computed_status==="void"?"Void":"Pending",payments:x.payments||[]}));
      db.invoices=db.invoices.filter(x=>!(x.businessId===client.businessId&&x.clientId===id)).concat(mapped);
      client.clientDocuments=data.documents||[];client.clientActivity=data.activity||[];
      if(localOpen)localOpen(id);
    }catch(error){notify("Client profile could not be refreshed from the server: "+error.message);if(localOpen)localOpen(id);}
  };
  window.linkServerClientDocument=async function(clientId,documentId){
    const client=db.clients.find(x=>x.id===clientId);if(!client)return;
    await api("/api/businesses/"+encodeURIComponent(client.businessId)+"/clients/"+encodeURIComponent(clientId)+"/documents/"+encodeURIComponent(documentId),{method:"POST",body:{}});
    await loadWorkspace();
    const refreshed=db.clients.find(x=>x.id===clientId);
    const data=await api("/api/businesses/"+encodeURIComponent(client.businessId)+"/clients/"+encodeURIComponent(clientId)+"/profile");
    if(refreshed)Object.assign(refreshed,{clientDocuments:data.documents||[],clientActivity:data.activity||[]});
    if(window.openClientProfile)window.openClientProfile(clientId);
  };
  window.updateServerCatalogDiscount=async function(itemId,discountId,discount){
    const item=db.catalogItems.find(x=>x.id===itemId);if(!item)return;
    await api("/api/businesses/"+encodeURIComponent(item.businessId)+"/catalog/"+encodeURIComponent(itemId)+"/discounts/"+encodeURIComponent(discountId),{method:"PATCH",body:discount});
    await loadWorkspace();
  };
  window.addServerCatalogDiscount=async function(itemId,discount){
    const item=db.catalogItems.find(x=>x.id===itemId);if(!item)return;
    await api("/api/businesses/"+encodeURIComponent(item.businessId)+"/catalog/"+encodeURIComponent(itemId)+"/discounts",{method:"POST",body:discount});
    await loadWorkspace();
  };
  window.editProject=function(id){
    const item=db.projects.find(x=>x.id===id);if(!item)return;
    window.showModal("projectModal");
    const form=$("#projectForm");form.elements.id.value=item.id;form.elements.businessId.value=item.businessId;form.elements.name.value=item.name;form.elements.client.value=item.client||"";form.elements.deadline.value=item.deadline||"";form.elements.status.value=item.status||"Planning";
    $("#projectModalTitle").textContent="Edit Project";
  };
  window.editInvoice=function(id){
    const item=db.invoices.find(x=>x.id===id);if(!item||["Paid","Void"].includes(item.status))return;
    const role=db.businesses.find(b=>b.id===item.businessId)?.role;
    if(!["owner","admin","finance"].includes(role))return notify("Your business role cannot edit invoices.");
    window.showModal("invoiceModal");const form=$("#invoiceForm");
    form.elements.id.value=item.id;form.elements.businessId.value=item.businessId;form.elements.number.value=item.number;form.elements.client.value=item.client;
    form.elements.amount.value=item.amountDecimal||item.amount;form.elements.currency.value=item.currency;form.elements.date.value=item.date;form.elements.dueDate.value=item.dueDate||"";
    form.elements.status.value=item.status;form.elements.vat.value=item.vat;form.elements.description.value=item.description||"";
    ["businessId","number","client","status"].forEach(name=>{form.elements[name].disabled=true;});
    $("#invoiceModalTitle").textContent="Edit Invoice";
  };
  window.editTask=function(id){
    const item=db.tasks.find(x=>x.id===id);if(!item)return;
    const role=item.workspace==="personal"?"owner":db.businesses.find(b=>b.id===item.businessId)?.role;
    if(item.workspace==="business"&&!["owner","admin","operator"].includes(role))return notify("Your business role cannot edit this task.");
    window.showModal("taskModal");
    const form=$("#taskForm");form.elements.id.value=item.id;form.elements.workspace.value=item.workspace;window.toggleTaskBusiness();form.elements.businessId.value=item.businessId||"";form.elements.title.value=item.title;form.elements.category.value=item.category;form.elements.priority.value=item.priority;form.elements.date.value=item.date||"";
    $("#taskModalTitle").textContent="Edit Task";
  };
  function values(form){return Object.fromEntries(new FormData(form).entries());}
  function businessPayload(x){return {name:x.name.trim(),legalName:x.name,registrationNumber:x.registration||"",currency:x.currency||"BWP",countryCode:"BW",status:(x.status||"Active").toLowerCase(),businessType:x.type||"Other",legalStructure:x.legal||"Other",email:x.email||"",phone:x.phone||"",vatRegistered:x.vatRegistered==="yes",vatRate:num(x.vatRate,14),incomeTaxRate:num(x.taxRate,10),logoDataUrl:x.logoDataUrl||"",invoiceTemplateId:x.invoiceTemplateId||"classic",quotationTemplateId:x.quotationTemplateId||"classic"};}
  function contactPayload(v){const t=(v||"").trim();return {email:t.includes("@")?t:undefined,phone:t&&!t.includes("@")?t:undefined,contactLabel:t};}
  function documentPayload(x) {
    const sourceMap={"Uploaded file":"uploaded_file","Email evidence":"email_evidence","Generated report":"generated_report","Other":"other"};
    const extractionMap={"Pending review":"pending_review","Extracted":"extracted","Verified":"verified","Rejected":"rejected","Failed":"failed"};
    return {
      name:x.name,category:x.category,documentType:x.type,
      issueDate:x.issueDate||undefined,expiryDate:x.expiryDate||undefined,
      issuingAuthority:x.issuingAuthority||undefined,status:(x.status||"Active").toLowerCase(),
      source:sourceMap[x.source]||"uploaded_file",
      sourceProvider:x.sourceProvider?x.sourceProvider.toLowerCase():undefined,
      extractionStatus:extractionMap[x.extractionStatus]||undefined,
      sourceMessageId:x.sourceMessageId||undefined,sourceEmailLink:x.sourceEmailLink||undefined,
      notes:x.notes||undefined
    };
  }
  function fileMime(file) {
    if(file.type)return file.type;
    const name=file.name.toLowerCase();
    if(name.endsWith(".pdf"))return "application/pdf";
    if(name.endsWith(".png"))return "image/png";
    if(name.endsWith(".jpg")||name.endsWith(".jpeg"))return "image/jpeg";
    if(name.endsWith(".webp"))return "image/webp";
    if(name.endsWith(".csv"))return "text/csv";
    if(name.endsWith(".txt"))return "text/plain";
    return "application/octet-stream";
  }
  async function uploadDocumentVersion(businessId,documentId,file) {
    const mimeType=fileMime(file);
    const metadata={fileName:file.name,mimeType};
    return api("/api/businesses/"+encodeURIComponent(businessId)+"/documents/"+encodeURIComponent(documentId)+"/versions",{method:"POST",body:file,raw:true,headers:{"X-Document-Metadata":JSON.stringify(metadata)}});
  }
  async function saveDocumentForm(form) {
    const x=values(form),file=form.elements.file.files[0],payload=documentPayload(x);
    if(!db.businesses.some(b=>b.id===x.businessId))throw new Error("Select a valid business.");
    if(x.id) {
      await api("/api/businesses/"+encodeURIComponent(x.businessId)+"/documents/"+encodeURIComponent(x.id),{method:"PATCH",body:payload});
      if(file)await uploadDocumentVersion(x.businessId,x.id,file);
    } else {
      if(!file)throw new Error("Select the original document file.");
      await api("/api/businesses/"+encodeURIComponent(x.businessId)+"/documents",{method:"POST",body:file,raw:true,headers:{"X-Document-Metadata":JSON.stringify({...payload,fileName:file.name,mimeType:fileMime(file)})}});
    }
    form.reset();form.elements.file.required=true;window.closeModals();
    $("#documentModal h3").textContent="Register Business Document";
    await loadWorkspace();notify(x.id?"Document details saved.":"Document uploaded to the private business library.");
  }
  async function downloadDocumentFile(id,version) {
    const doc=db.documents.find(x=>x.id===id);if(!doc)return;
    const path="/api/businesses/"+encodeURIComponent(doc.businessId)+"/documents/"+encodeURIComponent(id)+"/download"+(version?"?version="+encodeURIComponent(version):"");
    let response;
    try{response=await fetch(base()+path,{headers:{Authorization:"Bearer "+token},cache:"no-store",credentials:"omit"});}
    catch{throw new Error("Document service is unreachable.");}
    if(response.status===401){signOut("Your session expired. Sign in again.");throw new Error("Session expired.");}
    if(!response.ok){const error=await response.json().catch(()=>({}));throw new Error(error.error||"Unable to download document.");}
    const blob=await response.blob(),url=URL.createObjectURL(blob),link=document.createElement("a");
    link.href=url;link.download=version?(doc.versions||[]).find(v=>Number(v.version)===Number(version))?.fileName||doc.fileName:doc.fileName||"document";
    link.click();URL.revokeObjectURL(url);
  }
  async function saveForm(form) {
    const x=values(form);
    if(form.id==="documentForm"){await saveDocumentForm(form);return;}
    if(form.id==="businessForm"){
       const body=businessPayload(x),saved=await api(x.id?"/api/businesses/"+encodeURIComponent(x.id):"/api/businesses",{method:x.id?"PATCH":"POST",body}),businessId=x.id||saved.business.id,file=$("#businessPdfTemplateFile").files[0];
       if(file)await api("/api/businesses/"+encodeURIComponent(businessId)+"/documents",{method:"POST",body:file,raw:true,headers:{"X-Document-Metadata":JSON.stringify({name:file.name,category:"Sales & Marketing",documentType:"Invoice / quotation PDF template",status:"active",source:"uploaded_file",fileName:file.name,mimeType:"application/pdf",notes:"Custom PDF document template retained for reference. FounderOS does not yet merge generated fields into uploaded PDFs."})}});
     }
    else if(form.id==="clientForm"){await api("/api/businesses/"+encodeURIComponent(x.businessId)+"/clients"+(x.id?"/"+encodeURIComponent(x.id):""),{method:x.id?"PATCH":"POST",body:{name:x.name,email:x.email||undefined,phone:x.phone||undefined,contactLabel:[x.email,x.phone].filter(Boolean).join(" / "),relationship:x.project||"",companyName:x.companyName||"",billingAddress:x.billingAddress||"",physicalAddress:x.physicalAddress||"",taxIdentifier:x.taxIdentifier||"",preferredCurrency:x.preferredCurrency||undefined,paymentTermsDays:num(x.paymentTermsDays,30),notes:x.notes||"",status:x.status||"active"}});}
    else if(form.id==="catalogItemForm"){const existing=(db.catalogItems||[]).find(v=>v.id===x.id);const body={itemType:x.itemType,name:x.name,sku:x.sku||"",description:x.description||"",currency:x.currency||"BWP",unitPrice:normalizedAmount(x.unitPrice),unitLabel:x.unitLabel||"unit",isAvailable:x.isAvailable==="true",trackStock:x.itemType==="product"&&x.stockQuantity!=="",stockQuantity:x.stockQuantity===""?undefined:num(x.stockQuantity)};if(existing)await api("/api/businesses/"+encodeURIComponent(x.businessId)+"/catalog/"+encodeURIComponent(x.id),{method:"PATCH",body});else await api("/api/businesses/"+encodeURIComponent(x.businessId)+"/catalog",{method:"POST",body});}
    else if(form.id==="projectForm"){await api("/api/businesses/"+encodeURIComponent(x.businessId)+"/projects"+(x.id?"/"+encodeURIComponent(x.id):""),{method:x.id?"PATCH":"POST",body:{name:x.name,clientLabel:x.client||"",status:({"Planning":"planning","Active":"active","On Hold":"on_hold","Completed":"completed"})[x.status]||"planning",dueDate:x.deadline||undefined}});}
    else if(form.id==="quotationForm"){
       const businessId=x.businessId,b=db.businesses.find(v=>v.id===businessId),client=db.clients.find(c=>c.businessId===businessId&&String(c.name).trim().toLowerCase()===String(x.client).trim().toLowerCase());
       const amount=normalizedAmount(x.amount),tax=x.vat==="yes"&&b&&b.vatRegistered==="yes"?taxForAmount(amount,b.vatRate):"0.00";
       if(x.id)await api("/api/businesses/"+encodeURIComponent(businessId)+"/quotations/"+encodeURIComponent(x.id),{method:"PATCH",body:{subtotal:amount,taxAmount:tax,description:x.description||"",validUntil:x.validUntil}});
       else await api("/api/businesses/"+encodeURIComponent(businessId)+"/quotations",{method:"POST",body:{clientId:client?.id,clientName:x.client,currency:x.currency||"BWP",subtotal:amount,taxAmount:tax,issuedOn:x.date,validUntil:x.validUntil,description:x.description||"",templateId:x.templateId||b?.quotationTemplateId||"classic"}});
     }
     else if(form.id==="invoiceForm"){
      const existing=x.id?db.invoices.find(v=>v.id===x.id):null;
      const businessId=existing?existing.businessId:x.businessId;
      const b=db.businesses.find(v=>v.id===businessId),amount=normalizedAmount(x.amount);
      const vat=x.vat==="yes"&&b&&b.vatRegistered==="yes",tax=vat?taxForAmount(amount,b.vatRate):"0.00";
      if(existing){
        const reason=prompt("Reason for editing invoice "+existing.number+" (at least 5 characters):");
        if(reason===null)throw new Error("Invoice edit cancelled.");if(reason.trim().length<5)throw new Error("A meaningful invoice edit reason is required.");
        await api("/api/businesses/"+encodeURIComponent(businessId)+"/invoices/"+encodeURIComponent(existing.id),{method:"PATCH",body:{reason:reason.trim(),currency:x.currency||existing.currency,subtotal:amount,taxAmount:tax,issuedOn:x.date,dueOn:x.dueDate||existing.dueDate||undefined,description:x.description||"",vatApplicable:vat}});
      }else{
        await api("/api/businesses/"+encodeURIComponent(businessId)+"/invoices",{method:"POST",body:{invoiceNumber:x.number,clientName:x.client,clientId:(db.clients.find(c=>c.businessId===businessId&&String(c.name).trim().toLowerCase()===String(x.client).trim().toLowerCase())||{}).id,currency:x.currency||"BWP",subtotal:amount,taxAmount:tax,issuedOn:x.date,dueOn:x.dueDate||undefined,description:x.description||"",vatApplicable:vat,status:x.status==="Overdue"?"overdue":"issued"}});
        if(x.status==="Paid")notify("Invoice issued as unpaid. Record and verify matching income evidence before settlement.");
      }
    }
    else if(form.id==="expenseForm"){
      const kind=x.type==="Owner Drawing"?"owner_drawing":x.type==="Business Income"?"income":"expense";
      await api("/api/businesses/"+encodeURIComponent(x.businessId)+"/transactions",{method:"POST",body:{transactionType:kind,amount:normalizedAmount(x.amount),currency:x.currency||"BWP",occurredOn:x.date,description:x.description,category:x.category||"Other",vatIncluded:x.vat==="yes"}});
    }
    else if(form.id==="taskForm"){await api(x.id?"/api/tasks/"+encodeURIComponent(x.id):"/api/tasks",{method:x.id?"PATCH":"POST",body:{workspace:x.workspace,businessId:x.workspace==="business"?x.businessId:undefined,title:x.title,category:x.category,priority:x.priority,dueDate:x.date||(x.id?null:undefined)}});}
    else if(form.id==="eventForm"){await api(x.id?"/api/events/"+encodeURIComponent(x.id):"/api/events",{method:x.id?"PATCH":"POST",body:{title:x.title,category:x.category,businessId:x.businessId||undefined,day:x.day,start:x.start,end:x.end}});}
    else throw new Error("This form is not connected to the server.");
    form.reset();window.closeModals();await loadWorkspace();notify("Saved to FounderOS.");
  }
  document.addEventListener("submit",e=>{
    const form=e.target;
    if(!(form instanceof HTMLFormElement)||!["businessForm","clientForm","projectForm","invoiceForm","expenseForm","taskForm","eventForm","documentForm"].includes(form.id))return;
    e.preventDefault();e.stopImmediatePropagation();if(busy)return;busy=true;
    const button=form.querySelector("button[type=submit],button:not([type])");
    if(button){button.disabled=true;button.dataset.old=button.textContent;button.textContent="Saving…";}
    saveForm(form).catch(err=>notify(err.message||"Unable to save record.")).finally(()=>{busy=false;if(button){button.disabled=false;button.textContent=button.dataset.old||"Save";}});
  },true);

  window.save=function(){window.render();};
  window.convert=function(amount,from,to){
    if(from===to)return Number(amount)||0;
    const rate=Number(db.settings.exchangeRate);
    if(!Number.isFinite(rate)||rate<=0)return null;
    return from==="BWP"?Number(amount)/rate:Number(amount)*rate;
  };
  window.money=function(amount,currency){
    if(amount===null||amount===undefined||!Number.isFinite(Number(amount)))return "FX rate required";
    const symbol=currency==="USD"?"$":"P";
    return symbol+Number(amount||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
  };
  window.getBusinessTotals=function(id){
    const c=window.selectedCurrency(),inv=db.invoices.filter(x=>x.businessId===id),exp=db.expenses.filter(x=>x.businessId===id&&x.verificationStatus==="verified");
    const linked=new Set(inv.flatMap(x=>x.evidenceTransactionIds||[]));
    const sumConverted=(rows,amountOf)=>{let total=0,missing=false;for(const row of rows){const value=window.convert(amountOf(row),row.currency||"BWP",c);if(value===null)missing=true;else total+=value;}return missing?null:total;};
    const invoiceReceipts=sumConverted(inv.filter(x=>Number(x.paidAmount||0)>0),x=>x.paidAmount||0);
    const otherIncome=sumConverted((db.income||[]).filter(x=>x.businessId===id&&x.verificationStatus==="verified"&&!linked.has(x.id)),x=>x.amount);
    const revenue=invoiceReceipts===null||otherIncome===null?null:invoiceReceipts+otherIncome;
    const costs=sumConverted(exp.filter(x=>x.type==="Business Expense"),x=>x.amount);
    const drawings=sumConverted(exp.filter(x=>x.type==="Owner Drawing"),x=>x.amount);
    const outstanding=sumConverted(inv.filter(x=>!["Paid","Void"].includes(x.status)),x=>(x.totalAmount||x.amount)-(x.paidAmount||0));
    const vat=sumConverted(inv.filter(x=>x.status==="Paid"&&x.vat==="yes"),x=>x.taxAmount||0);
    const taxRate=Number(db.businesses.find(x=>x.id===id)?.taxRate||0)/100;
    return {revenue,costs,drawings,outstanding,vat,incomeReserve:revenue===null?null:revenue*taxRate,profit:revenue===null||costs===null?null:revenue-costs};
  };
  window.renderExpenses=function(){
    const rows=db.expenses.concat((db.income||[]).map(x=>({...x,type:"Business Income"})));
    const list=db.selectedBusiness==="all"?rows:rows.filter(x=>x.businessId===db.selectedBusiness),c=window.selectedCurrency();
    $("#expensesTable").innerHTML=list.map(x=>{
      const badge=x.verificationStatus==="verified"?"<span class=\"status\">Verified</span>":x.verificationStatus==="rejected"?"<span class=\"status overdue\">Rejected</span>":"<span class=\"status pending\">Needs review</span>";
      const canReview=["owner","admin","finance"].includes(db.businesses.find(b=>b.id===x.businessId)?.role);
      const action=x.verificationStatus==="needs_review"&&canReview?"<button class=\"btn small\" onclick=\"reviewTransaction('"+x.id+"','verified')\">Verify</button> <button class=\"btn danger small\" onclick=\"reviewTransaction('"+x.id+"','rejected')\">Reject</button>":"";
      return "<tr><td>"+esc(window.businessName(x.businessId))+"</td><td>"+esc(x.description)+"</td><td>"+esc(x.category)+"</td><td>"+esc(x.type)+"<br>"+badge+"</td><td>"+window.money(window.convert(x.amount,x.currency||"BWP",c),c)+"</td><td>"+esc(x.date)+"</td><td>"+action+"</td></tr>";
    }).join("")||window.emptyRow(7);
  };
  window.renderInvoices=function(){
    const c=window.selectedCurrency(),list=db.selectedBusiness==="all"?db.invoices:db.invoices.filter(x=>x.businessId===db.selectedBusiness);
    $("#invoicesTable").innerHTML=list.map(x=>{
      const total=x.totalAmount??x.amount;
      const canSettle=["owner","admin","finance"].includes(db.businesses.find(b=>b.id===x.businessId)?.role);
      const editAction=!["Paid","Partially Paid","Void"].includes(x.status)&&canSettle?' <button class="btn secondary small" onclick="editInvoice(\''+x.id+'\')">Edit</button>':"";
      const settle=!["Paid","Void"].includes(x.status)&&canSettle?' <button class="btn small" onclick="markPaid(\''+x.id+'\')">Record payment</button>':"";
      const receipt=Number(x.paidAmount||0)>0?' <button class="btn secondary small" onclick="printReceipt(\''+x.id+'\')">Receipts</button> <button class="btn secondary small" onclick="uploadInvoiceReceipt(\''+x.id+'\')">Attach PDF</button>':"";
      const voidAction=["Pending","Overdue"].includes(x.status)&&canSettle?' <button class="btn danger small" onclick="voidInvoice(\''+x.id+'\')">Void</button>':"";
      return "<tr><td>"+esc(window.businessName(x.businessId))+"</td><td>"+esc(x.number)+"</td><td>"+esc(x.client)+"</td><td>"+window.money(window.convert(total,x.currency||"BWP",c),c)+"</td><td>"+esc(x.date)+(x.dueDate?"<div class=\"doc-meta\">Due: "+esc(x.dueDate)+"</div>":"")+"</td><td>"+window.statusHTML(x.status)+"</td><td><button class=\"btn secondary small\" onclick=\"printInvoice('"+x.id+"')\">Print</button>"+editAction+settle+receipt+voidAction+"</td></tr>";
    }).join("")||window.emptyRow(7);
  };
  window.voidInvoice=async function(id){
    const invoice=db.invoices.find(x=>x.id===id);if(!invoice)return;
    const role=db.businesses.find(b=>b.id===invoice.businessId)?.role;
    if(!["owner","admin","finance"].includes(role))return notify("Your business role cannot void invoices.");
    if(!["Pending","Overdue"].includes(invoice.status))return notify("Only unpaid issued or overdue invoices can be voided.");
    const reason=prompt("Enter the reason for voiding invoice "+invoice.number+" (at least 5 characters):");
    if(reason===null)return;
    if(reason.trim().length<5)return notify("A meaningful void reason is required.");
    if(!confirm("Void invoice "+invoice.number+"? This action is recorded in the audit trail and cannot be undone."))return;
    try{await api("/api/businesses/"+encodeURIComponent(invoice.businessId)+"/invoices/"+encodeURIComponent(id)+"/void",{method:"POST",body:{reason:reason.trim()}});await loadWorkspace();notify("Invoice voided and audit-recorded.");}
    catch(error){notify(error.message);}
  };
  window.printReceipt=function(id){
    const invoice=db.invoices.find(x=>x.id===id);if(!invoice)return;
    const payments=invoice.payments||[];if(!payments.length)return notify("No payment receipt is available for this invoice yet.");
    let payment=payments[0];
    if(payments.length>1){
      const choices=payments.map((p,i)=>(i+1)+". "+p.paidOn+" · "+p.amount+" "+p.currency+" · "+(p.paymentReference||"No reference")).join("\n");
      const selected=Number(prompt("Choose a payment receipt:\n"+choices+"\nEnter the number:"));
      if(!Number.isInteger(selected)||selected<1||selected>payments.length)return;
      payment=payments[selected-1];
    }
    const business=db.businesses.find(x=>x.id===invoice.businessId);if(!business)return;
    const receiptNumber="RCT-"+invoice.number+"-"+String(payment.id).slice(-6).toUpperCase();
    const popup=window.open("","_blank");if(!popup)return notify("Allow popups to print the receipt.");
    const receiptHtml='<!doctype html><html><head><meta charset="utf-8"><title>'+esc(receiptNumber)+'</title><style>body{font-family:Arial,sans-serif;padding:40px;color:#172B45;max-width:760px;margin:auto}h1{color:#0B1F3A}table{width:100%;border-collapse:collapse;margin:28px 0}td{padding:12px;border-bottom:1px solid #dbe3ec}.note{font-size:12px;color:#53657A}</style></head><body><h1>'+esc(business.name)+'</h1><p>'+esc(business.email||"")+'<br>'+esc(business.phone||"")+'</p><h2>PAYMENT RECEIPT</h2><p>Receipt: '+esc(receiptNumber)+'<br>Invoice: '+esc(invoice.number)+'<br>Date: '+esc(payment.paidOn)+'</p><p>Received from: '+esc(invoice.client)+'</p><table><tr><td>Payment amount</td><td>'+esc(window.money(payment.amount,payment.currency))+'</td></tr><tr><td>Payment reference</td><td>'+esc(payment.paymentReference||"Not supplied")+'</td></tr><tr><td>Evidence transaction</td><td>'+esc(payment.evidenceTransactionId||"Not supplied")+'</td></tr></table><p class="note">This receipt is generated from a payment record stored in FounderOS and linked to verified business income evidence. Retain the source evidence with this receipt.</p></body></html>';
    popup.document.write(receiptHtml);
    popup.document.close();popup.print();
  };
  window.markPaid=async function(id){
    const inv=db.invoices.find(x=>x.id===id);if(!inv)return;
    const role=db.businesses.find(b=>b.id===inv.businessId)?.role;
    if(!["owner","admin","finance"].includes(role))return notify("Your business role cannot record invoice payments.");
    const remainingCents=centsOf(inv.remainingAmount||"0.00");
    if(remainingCents<=0n)return notify("Invoice has no remaining balance.");
    const matches=(db.income||[])
      .filter(x=>x.businessId===inv.businessId&&x.verificationStatus==="verified"&&x.currency===inv.currency)
      .map(x=>({...x,paymentCents:centsOf(x.amountDecimal||x.amount)}))
      .filter(x=>x.paymentCents>0n&&x.paymentCents<=remainingCents);
    if(!matches.length)return notify("No same-business verified income record can be allocated to this remaining balance.");
    let evidence=matches[0];
    if(matches.length>1){
      const choices=matches.map((x,i)=>(i+1)+". "+x.date+" · "+x.description+" · "+decimalOfCents(x.paymentCents)+" "+x.currency).join("\n");
      const n=Number(prompt("Choose verified income evidence to allocate:\n"+choices+"\nEnter the number:"));
      if(!Number.isInteger(n)||n<1||n>matches.length)return;
      evidence=matches[n-1];
    }
    const paymentAmount=decimalOfCents(evidence.paymentCents);
    const remainingAfter=decimalOfCents(remainingCents-evidence.paymentCents);
    if(!confirm("Record "+paymentAmount+" "+inv.currency+" against invoice "+inv.number+"? Remaining after payment: "+remainingAfter+" "+inv.currency+"."))return;
    try{
      await api("/api/businesses/"+encodeURIComponent(inv.businessId)+"/invoices/"+encodeURIComponent(inv.id)+"/payments",{method:"POST",body:{amount:paymentAmount,currency:inv.currency,paidOn:new Date().toISOString().slice(0,10),evidenceTransactionId:evidence.id}});
      await loadWorkspace();
      notify(remainingAfter==="0.00"?"Invoice fully settled.":"Partial payment recorded. Remaining balance: "+remainingAfter+" "+inv.currency+".");
    }catch(err){notify(err.message);}
  };
  window.reviewTransaction=async function(id,decision){
    const item=db.expenses.concat(db.income||[]).find(x=>x.id===id);if(!item)return;
    const role=db.businesses.find(b=>b.id===item.businessId)?.role;
    if(!["owner","admin","finance"].includes(role))return notify("Your business role cannot review financial evidence.");
    const note=prompt("Review note for the audit record:");if(note===null)return;
    try{await api("/api/businesses/"+encodeURIComponent(item.businessId)+"/transactions/"+encodeURIComponent(id)+"/review",{method:"PATCH",body:{decision,note:note.trim()||(decision==="verified"?"Reviewed against source evidence.":"Rejected during review.")}});await loadWorkspace();notify("Transaction "+decision+".");}catch(err){notify(err.message);}
  };
  window.removeItem=async function(collection,id){
    if(collection==="invoices")return notify("Invoices are preserved as financial records; use a controlled void workflow.");
    if(collection==="expenses")return notify("Financial transactions cannot be deleted. Reject a pending record or preserve its review history.");
    let path="",item;
    if(collection==="clients"||collection==="projects"){item=db[collection].find(x=>x.id===id);if(!item)return;path="/api/businesses/"+encodeURIComponent(item.businessId)+"/"+collection+"/"+encodeURIComponent(id);}
    else if(collection==="tasks")path="/api/tasks/"+encodeURIComponent(id);
    else return notify("This record type is not deletable through the current server API.");
    if(!confirm("Delete this record?"))return;
    try{await api(path,{method:"DELETE"});await loadWorkspace();notify("Record deleted.");}catch(err){notify(err.message);}
  };
  window.toggleTask=async function(id){
    const t=db.tasks.find(x=>x.id===id);if(!t)return;
    try{await api("/api/tasks/"+encodeURIComponent(id),{method:"PATCH",body:{isDone:!t.done}});await loadWorkspace();}catch(err){notify(err.message);}
  };
  window.renderCalendar=function(){
    const days=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
    $("#weekGrid").innerHTML=days.map(day=>"<div class=\"day\"><h4>"+day+"</h4>"+db.events.filter(x=>x.day===day&&(!x.businessId||db.selectedBusiness==="all"||x.businessId===db.selectedBusiness)).map(x=>"<div class=\"event\">"+esc(x.title)+"<small>"+esc(x.start)+" – "+esc(x.end)+"</small><small>"+esc(x.businessId?window.businessName(x.businessId):x.category)+"</small>"+(x.ownerUserId===db.currentUserId?"<small><button class=\"btn secondary small\" onclick=\"editFounderEvent('"+x.id+"')\">Edit</button> <button class=\"btn danger small\" onclick=\"deleteFounderEvent('"+x.id+"')\">Remove</button></small>":"")+"</div>").join("")+"</div>").join("");
  };
  window.editFounderEvent=function(id){
    const item=db.events.find(x=>x.id===id);if(!item||item.ownerUserId!==db.currentUserId)return;
    window.showModal("eventModal");
    const form=$("#eventForm");form.elements.id.value=item.id;form.elements.title.value=item.title;form.elements.category.value=item.category;form.elements.businessId.value=item.businessId||"";form.elements.businessId.disabled=true;form.elements.day.value=item.day;form.elements.start.value=item.start;form.elements.end.value=item.end;
    $("#eventModalTitle").textContent="Edit Time Block";
  };
  window.deleteFounderEvent=async function(id){if(!confirm("Remove this calendar event?"))return;try{await api("/api/events/"+encodeURIComponent(id),{method:"DELETE"});await loadWorkspace();}catch(err){notify(err.message);}};
  window.renderAuditTrail=function(){
    const select=$("#auditBusinessSelect"),rows=$("#auditEventRows"),notice=$("#auditAccessNotice"),count=$("#auditEventCount");
    if(!select||!rows||!notice||!count)return;
    const allowed=(db.businesses||[]).filter(b=>["owner","admin"].includes(b.role));
    const previous=select.value;
    select.innerHTML=allowed.map(b=>'<option value="'+esc(b.id)+'">'+esc(b.name)+'</option>').join("");
    if(!allowed.length){
      select.disabled=true;notice.hidden=false;
      notice.textContent="The audit register is available only to business owners and administrators.";
      count.textContent="";rows.innerHTML=window.emptyRow(6);return;
    }
    select.disabled=false;notice.hidden=true;
    const chosen=allowed.some(b=>b.id===previous)?previous:allowed[0].id;
    select.value=chosen;
    const events=(db.auditEvents||{})[chosen]||[];
    count.textContent="Showing "+events.length+" of up to 100 recent events. Newest first.";
    rows.innerHTML=events.map(event=>{
      const metadata=esc(JSON.stringify(event.metadata||{},null,2));
      return "<tr><td>"+esc(new Date(event.occurred_at).toLocaleString())+"</td><td>"+esc(event.actor_name||event.actor_email||"System")+"</td><td>"+esc(event.event_type||"—")+"</td><td>"+esc(event.entity_type||"—")+"</td><td><code>"+esc(event.entity_id||"—")+"</code></td><td><details><summary>View</summary><pre style='white-space:pre-wrap;max-width:440px;overflow-wrap:anywhere'>"+metadata+"</pre></details></td></tr>";
    }).join("")||window.emptyRow(6);
  };
  let latestTeamInviteToken="",latestTeamInviteBusiness="";
  window.renderTeam=function(){
    const select=$("#teamBusinessSelect");if(!select)return;
    const previous=select.value;
    select.innerHTML=db.businesses.map(b=>'<option value="'+escapeHTML(b.id)+'">'+escapeHTML(b.name)+'</option>').join("");
    if(!db.businesses.length){
      $("#teamAccessNotice").hidden=false;$("#teamAccessNotice").textContent="Create or join a business workspace before managing its team.";
      $("#teamInvitePanel").hidden=true;$("#teamMembersList").innerHTML="";$("#teamInvitationsList").innerHTML="";
      $("#teamInviteTokenPanel").hidden=true;return;
    }
    const chosen=db.businesses.some(b=>b.id===previous)?previous:(db.businesses.some(b=>b.id===db.selectedBusiness)?db.selectedBusiness:db.businesses[0].id);
    select.value=chosen;
    const business=db.businesses.find(b=>b.id===chosen),authorized=["owner","admin"].includes(business.role);
    $("#teamAccessNotice").hidden=authorized;
    $("#teamAccessNotice").textContent=authorized?"":"Only business owners and administrators can view membership and manage invitations.";
    $("#teamInvitePanel").hidden=!authorized;
    const members=(db.members||{})[chosen]||[],invitations=(db.invitations||{})[chosen]||[];
    $("#teamMembersList").innerHTML=members.length?'<table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Joined</th><th>Access</th></tr></thead><tbody>'+members.map(m=>{const controls=authorized&&m.role!=="owner"?'<select id="memberRole_'+escapeHTML(m.user_id)+'" aria-label="Role for '+escapeHTML(m.display_name||m.email)+'"><option value="viewer" '+(m.role==="viewer"?'selected':'')+'>Viewer</option><option value="operator" '+(m.role==="operator"?'selected':'')+'>Operator</option><option value="finance" '+(m.role==="finance"?'selected':'')+'>Finance</option><option value="admin" '+(m.role==="admin"?'selected':'')+(business.role!=="owner"?' disabled':'')+'>Administrator</option></select> <button class="btn secondary small" data-member-role-user="'+escapeHTML(m.user_id)+'">Save role</button>':(authorized?'Owner protected':'Restricted');const removeAction=authorized&&m.role!=="owner"&&(business.role==="owner"||m.role!=="admin")?'<button class="btn danger small" data-member-remove-user="'+escapeHTML(m.user_id)+'">Remove</button>':"";return '<tr><td>'+escapeHTML(m.display_name||"—")+'</td><td>'+escapeHTML(m.email)+'</td><td>'+escapeHTML(m.role)+'</td><td>'+escapeHTML(m.joined_at?new Date(m.joined_at).toLocaleDateString():"—")+'</td><td>'+controls+removeAction+'</td></tr>';}).join('')+'</tbody></table>':'<p class="doc-meta">No member records are available or you do not have permission to view them.</p>';
    $("#teamInvitationsList").innerHTML=invitations.length?'<table><thead><tr><th>Email</th><th>Role</th><th>Expires</th><th></th></tr></thead><tbody>'+invitations.map(v=>'<tr><td>'+escapeHTML(v.email)+'</td><td>'+escapeHTML(v.role)+'</td><td>'+escapeHTML(new Date(v.expires_at).toLocaleDateString())+'</td><td><button class="btn danger small" onclick="revokeTeamInvitation(\''+escapeHTML(v.id)+'\')">Revoke</button></td></tr>').join("")+'</tbody></table>':'<p class="doc-meta">No active invitations.</p>';
    const adminRoleOption=$("#teamInviteRole").querySelector('option[value="admin"]');adminRoleOption.disabled=business.role!=="owner";if(adminRoleOption.disabled&&$("#teamInviteRole").value==="admin")$("#teamInviteRole").value="viewer";
    const tokenPanel=$("#teamInviteTokenPanel");
    tokenPanel.hidden=!(latestTeamInviteToken&&latestTeamInviteBusiness===chosen);
    if(!tokenPanel.hidden)$("#teamInviteTokenDisplay").textContent=latestTeamInviteToken;
  };
  window.removeTeamMember=async function(userId){
    const businessId=$("#teamBusinessSelect").value,member=(db.members[businessId]||[]).find(x=>x.user_id===userId);
    if(!member)return;
    const actorRole=db.businesses.find(b=>b.id===businessId)?.role;
    if(!["owner","admin"].includes(actorRole))return notify("Only owners and administrators can remove members.");
    if(member.role==="owner")return notify("The business owner cannot be removed.");
    if(actorRole==="admin"&&member.role==="admin")return notify("Only the owner can remove another administrator.");
    const reason=prompt("Reason for removing "+(member.display_name||member.email)+" (at least 5 characters):");
    if(reason===null)return;
    if(reason.trim().length<5)return notify("A removal reason is required.");
    if(!confirm("Remove "+(member.display_name||member.email)+" from this business? Their access to this business will end immediately."))return;
    try{await api("/api/businesses/"+encodeURIComponent(businessId)+"/members/"+encodeURIComponent(userId),{method:"DELETE",body:{reason:reason.trim()}});await loadWorkspace();notify("Member removed. The action is recorded in the audit trail.");}
    catch(error){notify(error.message);}
  };
  window.updateTeamMemberRole=async function(userId){
    const businessId=$("#teamBusinessSelect").value,select=document.getElementById("memberRole_"+userId),role=select?.value;
    if(!role)return notify("Select a member role.");
    const member=(db.members[businessId]||[]).find(x=>x.user_id===userId);if(!member)return;
    if(member.role===role)return notify("The member already has this role.");
    if(role==="admin"&&db.businesses.find(b=>b.id===businessId)?.role!=="owner")return notify("Only the business owner can grant administrator access.");
    if(!confirm("Change "+(member.display_name||member.email)+" from "+member.role+" to "+role+"?"))return;
    try{await api("/api/businesses/"+encodeURIComponent(businessId)+"/members/"+encodeURIComponent(userId),{method:"PATCH",body:{role}});await loadWorkspace();notify("Member role updated and recorded in the audit trail.");}
    catch(error){notify(error.message);}
  };
  window.createTeamInvitation=async function(){
    const businessId=$("#teamBusinessSelect").value,email=$("#teamInviteEmail").value.trim(),role=$("#teamInviteRole").value;
    const business=db.businesses.find(b=>b.id===businessId);
    if(!business||!["owner","admin"].includes(business.role))return notify("You do not have permission to invite members.");
    if(role==="admin"&&business.role!=="owner")return notify("Only the business owner can invite another administrator.");
    if(!email)return notify("Enter the recipient's account email.");
    try{
      const result=await api("/api/businesses/"+encodeURIComponent(businessId)+"/invitations",{method:"POST",body:{email,role}});
      latestTeamInviteToken=result.inviteToken;latestTeamInviteBusiness=businessId;
      $("#teamInviteEmail").value="";await loadWorkspace();
      notify("Invitation created. Deliver the one-time token securely to "+email+".");
    }catch(error){notify(error.message);}
  };
  window.copyTeamInvitationToken=async function(){
    if(!latestTeamInviteToken)return;
    try{await navigator.clipboard.writeText(latestTeamInviteToken);notify("Invitation token copied.");}
    catch{prompt("Copy this one-time invitation token:",latestTeamInviteToken);}
  };
  window.revokeTeamInvitation=async function(invitationId){
    const businessId=$("#teamBusinessSelect").value;
    if(!confirm("Revoke this pending invitation? The token will stop working."))return;
    try{await api("/api/businesses/"+encodeURIComponent(businessId)+"/invitations/"+encodeURIComponent(invitationId),{method:"DELETE"});await loadWorkspace();notify("Invitation revoked.");}
    catch(error){notify(error.message);}
  };
  window.acceptTeamInvitation=async function(){
    const token=$("#teamAcceptToken").value.trim();if(!token)return notify("Paste an invitation token.");
    try{await api("/api/invitations/accept",{method:"POST",body:{token}});$("#teamAcceptToken").value="";await loadWorkspace();notify("Business invitation accepted. The workspace is now available in your account.");}
    catch(error){notify(error.message);}
  };
  window.saveGlobalSettings=async function(){
    const raw=$("#exchangeRate").value.trim();
    const body={founderName:$("#founderName").value.trim(),defaultCurrency:$("#defaultCurrency").value,exchangeRate:null};
    if(raw!==""){const rate=num(raw);if(rate<=0)return notify("Enter a valid positive exchange rate or leave it blank.");body.exchangeRate=rate;}
    try{await api("/api/preferences",{method:"PUT",body});db.settings={...db.settings,...body,exchangeRate:body.exchangeRate??0};window.render();notify("Preferences saved to your account.");}catch(err){notify(err.message);}
  };
  window.downloadDocument=function(id){downloadDocumentFile(id).catch(err=>notify(err.message));};
  window.viewDocumentVersions=function(id){
    const doc=db.documents.find(x=>x.id===id);if(!doc)return;
    const versions=doc.versions||[];
    const list=versions.map(v=>"v"+v.version+" — "+v.fileName+" — "+new Date(v.uploadedAt).toLocaleString()).join("\\n");
    const choice=prompt("Stored versions for "+doc.name+":\\n"+list+"\\n\\nEnter a version number to download it, or Cancel.");
    if(choice===null||choice.trim()==="")return;
    if(!versions.some(v=>String(v.version)===choice.trim()))return notify("That version number does not exist.");
    downloadDocumentFile(id,Number(choice)).catch(err=>notify(err.message));
  };
  window.addDocumentVersion=async function(input){
    const id=input.dataset.documentId,file=input.files&&input.files[0];if(!id||!file)return;
    const doc=db.documents.find(x=>x.id===id);if(!doc)return;
    try{await uploadDocumentVersion(doc.businessId,id,file);await loadWorkspace();notify("New version uploaded. Verification has been reset.");}
    catch(err){notify(err.message);}
  };
  window.removeDocument=async function(id){
    const doc=db.documents.find(x=>x.id===id);if(!doc||!confirm("Archive this document? Its versions and audit history will be retained."))return;
    try{await api("/api/businesses/"+encodeURIComponent(doc.businessId)+"/documents/"+encodeURIComponent(id),{method:"DELETE"});await loadWorkspace();notify("Document archived; evidence retained.");}
    catch(err){notify(err.message);}
  };
  window.verifyDocument=async function(id,decision){
    const doc=db.documents.find(x=>x.id===id);if(!doc)return;
    const note=prompt("Record the verification basis (minimum 5 characters):");if(note===null)return;
    if(note.trim().length<5)return notify("A meaningful verification note is required.");
    try{await api("/api/businesses/"+encodeURIComponent(doc.businessId)+"/documents/"+encodeURIComponent(id)+"/verification",{method:"PATCH",body:{decision,note:note.trim()}});await loadWorkspace();notify("Document "+decision+".");}
    catch(err){notify(err.message);}
  };
  window.saveDocumentRequirements=async function(){
    const id=window.currentBusinessId();
    if(!id)return notify("Select one business to configure its requirements.");
    const requirements=[...document.querySelectorAll("#docRequirements input[type=checkbox]:checked")].map(x=>x.value);
    try{await api("/api/businesses/"+encodeURIComponent(id)+"/document-requirements",{method:"PUT",body:{requirements}});await loadWorkspace();notify("Document requirements saved to the business workspace.");}
    catch(err){notify(err.message);}
  };
  window.resetData=function(){notify("Remote records are not erased from this screen. Use approved retention and account-administration procedures.");};
  document.addEventListener("submit",event=>{
    const form=event.target;
    if(!(form instanceof HTMLFormElement)||!["businessForm","clientForm","projectForm","invoiceForm","quotationForm","expenseForm","taskForm","eventForm"].includes(form.id))return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if(busy)return;
    busy=true;
    const button=form.querySelector("button[type=submit],button:not([type])");
    if(button){button.disabled=true;button.dataset.old=button.textContent;button.textContent="Saving…";}
    saveForm(form).catch(error=>notify(error.message||"Unable to save record.")).finally(()=>{
      busy=false;
      if(button){button.disabled=false;button.textContent=button.dataset.old||"Save";}
    });
  },true);
  async function start(){
    installShell();
    setMode("login");
    if(!token){gate(true);return;}
    try{const me=await api("/api/auth/me");$("#founderosUserLabel").textContent=me.user.display_name||me.user.email;gate(false);await loadWorkspace();}
    catch(err){token="";sessionStorage.removeItem(TOKEN_KEY);gate(true,err.message);}
  }
  start();
})();