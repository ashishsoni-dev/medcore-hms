// Read-only populated Compose browser acceptance. Only ordinary auth writes are allowed.
// Run in a disposable non-root container sharing only the gateway network namespace.
// Do not print raw errors, credentials, request bodies, or response bodies.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { createRequire } = require('node:module');
const { buildDemoPlan, demoId } = require('../prisma/demo-foundation.cjs');
const { Client } = require('pg');
const dotenv = require('dotenv');
const frontend = 'http://127.0.0.1:3000';
const api = 'http://127.0.0.1:3001';
const names = ['demo.platform', 'demo.a.admin', 'demo.b.doctor1', 'demo.a.nurse', 'demo.b.reception', 'demo.a.lab', 'demo.b.pharmacy', 'demo.a.accounts', 'demo.b.patient'];
const titles = { SUPER_ADMIN:'Platform overview', HOSPITAL_ADMIN:'Hospital overview', DOCTOR:null, NURSE:'Nurse dashboard', RECEPTIONIST:'Receptionist dashboard', LAB_TECHNICIAN:'Laboratory dashboard', PHARMACIST:'Pharmacy dashboard', ACCOUNTANT:'Finance dashboard', PATIENT:'Patient dashboard' };
const authWrites = new Set(['/auth/login','/auth/refresh','/auth/logout']);
let stage = 'preflight';
function check(value, message) { if (!value) throw new Error(message); }
function allowRequest(raw, method) {
  const url = new URL(raw);
  return (url.origin === frontend && ['GET','HEAD'].includes(method)) ||
    (url.origin === api && (['GET','HEAD','OPTIONS'].includes(method) || (method === 'POST' && !url.search && authWrites.has(url.pathname)))) ||
    ['data:','blob:'].includes(url.protocol);
}
function validateCredentials(payload) {
  check(payload && payload.format === 1 && Number.isFinite(Date.parse(payload.createdAt)) && Array.isArray(payload.accounts), 'Invalid credential file');
  const plan = buildDemoPlan(new Date(payload.createdAt));
  check(payload.accounts.length === plan.accounts.length && new Set(payload.accounts.map(a=>a.email)).size === plan.accounts.length, 'Unexpected demo identities');
  const map = new Map(payload.accounts.map(a=>[a.email,a]));
  for (const account of plan.accounts) {
    const supplied = map.get(account.email);
    check(supplied && supplied.role === account.role && supplied.hospitalId === account.hospitalId && /^MedCoreDemo9![0-9a-f]{36}$/.test(supplied.password), 'Invalid demo account');
  }
  check(new Set(payload.accounts.map(a=>a.password)).size === payload.accounts.length, 'Non-unique demo passwords');
  return names.map(name=>{
    const email = `${name}@example.invalid`;
    const account = plan.accounts.find(a=>a.email===email);
    check(account, 'Missing demo role');
    return {...account,password:map.get(email).password};
  });
}
function readCredentials() {
  // The Windows parent decrypts the selected installation's DPAPI file and
  // supplies only the payload through stdin, not argv, env or a mounted file.
  check(process.platform === 'linux' && process.getuid() > 0 && process.env.MEDCORE_COMPOSE_BROWSER === 'true', 'Restricted disposable Linux browser required');
  const input = readFileSync(0, 'utf8');
  check(input.length > 0 && input.length < 1024 * 1024, 'Invalid input size');
  return validateCredentials(JSON.parse(input));
}
async function withLocalClient(action) {
  // Never mount owner, Redis, auth or clinical credentials into this browser container.
  const env = dotenv.parse(readFileSync(resolve(__dirname, '../.env')));
  check(Object.keys(env).length === 1 && typeof env.APP_DATABASE_URL === 'string', 'Expected only restricted runtime configuration');
  const url = new URL(env.APP_DATABASE_URL);
  check(url.protocol === 'postgresql:' && url.username === 'medcore_app' && url.hostname === '127.0.0.1' && url.port === '5432' && url.pathname === '/medcore' && !url.search && !url.hash && /^[a-f0-9]{64}$/.test(url.password), 'Unexpected runtime database configuration');
  const client = new Client({connectionString: url.href, connectionTimeoutMillis:5000, options:'-c default_transaction_read_only=on'});
  await client.connect();
  try {
    const {rows} = await client.query(`SELECT current_database() AS db, current_user AS username, current_setting('transaction_read_only') AS readonly, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls FROM pg_roles WHERE rolname=current_user`);
    const row = rows[0];
    check(rows.length === 1 && row.db === 'medcore' && row.username === 'medcore_app' && row.readonly === 'on' && !row.rolsuper && !row.rolcreaterole && !row.rolcreatedb && !row.rolreplication && !row.rolbypassrls, 'Restricted read-only database connection required');
    return await action(client);
  } finally { await client.end(); }
}
async function sessionRows(account) {
  return withLocalClient(async client=>{
    const {rows}=await client.query('SELECT id,"createdAt","lastSeenAt","revokedAt","reuseDetectedAt" FROM "AuthSession" WHERE "userId"=$1',[account.id]);
    return rows;
  });
}
async function preflight(accounts) {
  // Match every selected DPAPI credential to the configured local DB before browser use.
  const { compare } = require('bcrypt');
  await withLocalClient(async client=>{
    await client.query('BEGIN READ ONLY');
    try {
      for (const account of accounts) {
        const {rows}=await client.query('SELECT u.id,u.name,u.email,u."roleCode",u."passwordHash",u.active,u."emailVerifiedAt",m."hospitalId" FROM "User" u LEFT JOIN "HospitalMembership" m ON m."userId"=u.id WHERE u.id=$1',[account.id]);
        const row=rows[0];
        check(rows.length===1 && row.name===account.name && row.email===account.email && row.roleCode===account.role && row.hospitalId===account.hospitalId && row.active && row.emailVerifiedAt && await compare(account.password,row.passwordHash), 'Demo identity or password changed');
      }
    } finally { await client.query('ROLLBACK'); }
  });
  for (const url of [`${frontend}/login`,`${api}/health`]) {
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(5000)});
    check(response.status===200,'Local application unavailable');
  }
  const directory=await fetch(`${api}/hospitals/public`,{redirect:'error',signal:AbortSignal.timeout(5000)});
  check(directory.ok,'Hospital directory unavailable');
  const body=await directory.json();
  check(body.success && Array.isArray(body.data) && body.data.length === 2 && ['a','b'].every(t=>body.data.some(h=>h.id===demoId('hospital:'+t) && h.name===`MedCore Fictional Demo Hospital ${t.toUpperCase()}`)), 'Wrong local API or missing demo hospitals');
}
function readResponse(page,path,query={},method='GET') {
  const pending=page.waitForResponse(response=>{
    const u=new URL(response.url());
    return u.origin===api && u.pathname===path && response.request().method()===method && Object.entries(query).every(([k,v])=>u.searchParams.get(k)===v);
  },{timeout:25000});
  void pending.catch(()=>{});
  return pending;
}
async function dataOf(pending) {
  const response=await pending;
  check(response.status()===200,'API read failed (including rate limits)');
  const body=await response.json();
  check(body.success===true,'API returned unsuccessful result');
  return body.data;
}
function assertCore(data,account) {
  const core=data.core;
  check(data.role===account.role && core?.role===account.role && core.hospitalId===account.hospitalId,'Dashboard scope mismatch');
  if (account.role!=='SUPER_ADMIN') {
    const tenant=account.hospitalId===demoId('hospital:a')?'A':'B';
    check(core.hospitalName===`MedCore Fictional Demo Hospital ${tenant}`,'Unexpected hospital');
    if (core.groups) for (const group of Object.values(core.groups)) check(group.rows.every(r=>r.hospitalId===account.hospitalId),'Foreign dashboard row');
  }
  switch(account.role) {
    case 'SUPER_ADMIN': check(core.counts.verifiedHospitals>=2 && ['a','b'].every(t=>core.groups.hospitals.rows.some(r=>r.hospitalId===demoId('hospital:'+t))),'Demo hospitals absent'); break;
    case 'HOSPITAL_ADMIN': check(core.counts.activeDoctors===4 && core.counts.activeBeds===6 && core.counts.occupiedBeds===1,'Hospital capacity mismatch'); break;
    case 'DOCTOR': check(core.recentPrescriptions.some(r=>r.id===demoId('b:rx:0')),'Doctor prescription not found'); break;
    case 'NURSE': check(core.assignedWards===1 && core.occupiedBeds===1 && core.activeBeds===6,'Assigned ward mismatch'); break;
    case 'RECEPTIONIST': check(core.draftInvoices===1,'Draft invoice mismatch'); break;
    case 'LAB_TECHNICIAN': check(core.counts.ordered===1 && core.counts.pendingApproval===1 && core.counts.approved===1,'Lab counts mismatch'); break;
    case 'PHARMACIST': check(core.counts.pending===1 && core.counts.verified===1 && core.counts.activeMedicines===4,'Pharmacy counts mismatch'); break;
    case 'ACCOUNTANT': check(core.counts.draftInvoices===1 && core.counts.outstandingInvoices===2 && core.amounts.outstanding==='1000.00','Finance counts mismatch'); break;
    case 'PATIENT': check(core.patientId===demoId('b:patient:0') && core.releasedRecords>=1 && core.approvedLabReports===1 && core.releasedPrescriptions===2 && core.issuedInvoices===2 && core.outstandingBalance==='700.00','Patient summary mismatch'); break;
    default: throw new Error('Unexpected role');
  }
}
async function verifyAnalytics(page,expect,account) {
  const initial=readResponse(page,'/analytics/revenue');
  await page.goto(`${frontend}/analytics`);
  await dataOf(initial);
  const main=page.locator('main#main-content');
  await expect(main.getByRole('heading',{name:'Analytics & Reports',exact:true})).toBeVisible();
  await expect(main.getByRole('button',{name:'Export report',exact:true})).toBeEnabled();
  const service=readResponse(page,'/analytics/operations',{report:'appointments'});
  await main.getByRole('button',{name:'Service reports',exact:true}).click();
  await dataOf(service);
  await main.locator('#ar-live-report').selectOption('occupancy');
  const report=readResponse(page,'/analytics/operations',{report:'occupancy'});
  await main.getByRole('button',{name:'Generate report',exact:true}).click();
  const result=await dataOf(report);
  check(result.hospitalId===account.hospitalId && result.rows.length===1 && result.rows[0].key===demoId('a:ward'),'Report scope mismatch');
  assert.deepEqual(result.rows[0].values,[1,5,0]);
  await expect(main.getByRole('img',{name:'Fictional General Ward: 1, 5, 0 occupied, available, unavailable',exact:true})).toBeVisible();
  await expect(main.getByText('1/6 occupied',{exact:true})).toBeVisible();
  console.log('PASS populated ward analytics matches live 1/6 occupied beds');
}
async function pdfDownload(pending,filename) {
  const download=await pending;
  try {
    check(download.suggestedFilename()===filename && await download.failure()===null,'PDF download failed');
    const chunks=[]; let length=0;
    for await (const chunk of await download.createReadStream()) { length+=chunk.length; check(length<=8*1024*1024,'PDF too large'); chunks.push(chunk); }
    check(length>=100 && Buffer.concat(chunks).subarray(0,5).toString('ascii')==='%PDF-','Invalid PDF');
  } finally { await download.delete(); }
}
function downloadPending(page) { const pending=page.waitForEvent('download',{timeout:30000}); void pending.catch(()=>{}); return pending; }
async function verifyPatient(page,expect,account) {
  stage='PATIENT: private prescription PDF';
  const main=page.locator('main#main-content');
  const prescriptionId=demoId('b:rx:0');
  const read=readResponse(page,'/prescriptions',{page:'1',limit:'20'});
  await page.goto(`${frontend}/portal?tab=prescriptions`);
  const prescriptions=await dataOf(read);
  check(prescriptions.length===2 && prescriptions.every(r=>r.hospitalId===account.hospitalId && r.patientId===demoId('b:patient:0')) && prescriptions.some(r=>r.id===prescriptionId && r.fulfillmentStatus==='FULFILLED') && prescriptions.some(r=>r.id===demoId('b:rx:15') && r.fulfillmentStatus==='PENDING'),'Prescription scope mismatch');
  const card=main.getByRole('article').filter({has:page.getByText('Fulfilled',{exact:true})});
  await expect(card).toHaveCount(1);
  await expect(card).toBeVisible();
  const pdf=readResponse(page,`/prescriptions/${prescriptionId}/pdf`);
  await card.getByRole('button',{name:'Prepare signed PDF',exact:true}).click();
  const response=await pdf;
  check(response.status()===200 && response.headers()['content-type'].includes('application/pdf'),'Prescription PDF unavailable');
  const link=card.getByRole('link',{name:'Download PDF',exact:true});
  await expect(link).toBeVisible();
  const downloaded=downloadPending(page); await link.click(); await pdfDownload(downloaded,`prescription-${prescriptionId}.pdf`);
  await card.getByRole('button',{name:'Close PDF',exact:true}).click();
  console.log('PASS private signed prescription PDF generated and downloaded locally');
  stage='PATIENT: issued invoices and receipt';
  const invoices=readResponse(page,'/invoices',{page:'1',limit:'20'});
  await page.goto(`${frontend}/portal?tab=billing`);
  const rows=await dataOf(invoices);
  const paidId=demoId('b:invoice:0'), issuedId=demoId('b:invoice:15');
  check(rows.length===2 && rows.every(r=>r.hospitalId===account.hospitalId && r.patientId===demoId('b:patient:0')) && rows.some(r=>r.id===paidId && r.status==='PAID' && r.total==='668.50' && r.outstanding==='0.00') && rows.some(r=>r.id===issuedId && r.status==='ISSUED' && r.total==='700.00'),'Invoice scope or total mismatch');
  const invoiceRow=number=>main.getByRole('region',{name:'Invoice directory',exact:true}).getByRole('row').filter({hasText:number});
  const detail=readResponse(page,`/invoices/${paidId}`), history=readResponse(page,`/invoices/${paidId}/payments`);
  await invoiceRow('DEMO-INV-B-0').getByRole('button',{name:'View invoice',exact:true}).click();
  check((await dataOf(detail)).id===paidId,'Wrong invoice');
  const payments=await dataOf(history), paymentId=demoId(paidId+':cash');
  check(payments.length===1 && payments[0].id===paymentId && payments[0].method==='CASH' && payments[0].status==='SUCCEEDED' && payments[0].amount==='668.50','Wrong cash ledger');
  const receipt=readResponse(page,`/payments/${paymentId}/receipt`), file=downloadPending(page);
  await main.getByRole('button',{name:'Download receipt',exact:true}).click();
  const receiptResponse=await receipt;
  check(receiptResponse.status()===200 && receiptResponse.headers()['content-type'].includes('application/pdf'),'Receipt unavailable');
  await pdfDownload(file,`receipt-${paymentId}.pdf`);
  console.log('PASS fictional cash ledger and private receipt PDF available locally');
  // Fresh list rather than depending on drawer close control or retained selection.
  stage='PATIENT: simulated payment label';
  const repeated=readResponse(page,'/invoices',{page:'1',limit:'20'}); await page.reload(); await dataOf(repeated);
  const unpaid=readResponse(page,`/invoices/${issuedId}`), unpaidHistory=readResponse(page,`/invoices/${issuedId}/payments`);
  await invoiceRow('DEMO-INV-B-15').getByRole('button',{name:'View invoice',exact:true}).click();
  check((await dataOf(unpaid)).outstanding==='700.00' && (await dataOf(unpaidHistory)).length===0,'Unpaid ledger changed');
  const simulation=main.getByRole('region',{name:'Simulated payment',exact:true});
  await expect(simulation.getByRole('heading',{name:'Online payment (simulated demo)',exact:true})).toBeVisible();
  await expect(simulation.getByText(/No real money, card details, UPI ID or external account is needed/)).toBeVisible();
  await expect(simulation.getByRole('button',{name:/Simulate payment/})).toBeDisabled();
  console.log('PASS clearly labelled simulated checkout; no payment submitted');
  stage='PATIENT: local notification inbox';
  await page.goto(`${frontend}/notifications`);
  await expect(main.getByRole('heading',{name:'Notifications',exact:true})).toBeVisible();
  await expect(main.getByRole('heading',{name:'Prescription ready',exact:true})).toBeVisible();
  await expect(main.getByRole('heading',{name:'Laboratory report approved',exact:true})).toBeVisible();
  await expect(main.getByRole('heading',{name:'Appointment confirmed',exact:true})).toBeVisible();
  console.log('PASS seeded in-app notifications available locally; no read-status changes');
}
async function runRole(browser,expect,account) {
  const before=new Set((await sessionRows(account)).map(r=>r.id));
  const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce',serviceWorkers:'block',acceptDownloads:true});
  let blocked=0, errors=0, signedOut=false;
  const page=await context.newPage();
  page.setDefaultTimeout(20000); page.setDefaultNavigationTimeout(25000);
  page.on('pageerror',()=>{errors++;});
  await context.route('**/*',async route=>{ if(allowRequest(route.request().url(),route.request().method())) await route.continue(); else {blocked++;await route.abort();} });
  await context.routeWebSocket('**/*',async socket=>{ const u=new URL(socket.url()); if(u.origin==='ws://127.0.0.1:3001' && ['/socket.io','/socket.io/'].includes(u.pathname)) socket.connectToServer(); else {blocked++;await socket.close();} });
  async function signOut() {
    const pending=readResponse(page,'/auth/logout',{},'POST');
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    check((await pending).status()===200,'Logout failed');
    await expect(page).toHaveURL(`${frontend}/login`);
    check(!(await context.cookies()).some(c=>c.name==='medcore_refresh'),'Refresh cookie remained');
    signedOut=true;
  }
  try {
    stage=`${account.role}: login`;
    const google=readResponse(page,'/auth/google'); await page.goto(`${frontend}/login`);
    check((await dataOf(google)).enabled===false,'Google OAuth enabled');
    await expect(page.getByRole('button',{name:'Continue with Google'})).toBeDisabled();
    await page.locator('#login-email').fill(account.email); await page.locator('#login-password').fill(account.password);
    const login=readResponse(page,'/auth/login',{},'POST'), dashboard=readResponse(page,'/dashboard',{core:'true'});
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    // Only status here; login's body may be discarded by application navigation.
    const loginStatus=(await login).status();
    if(loginStatus===429) stage=`${account.role}: authentication rate limited (429)`;
    check(loginStatus===200,'Login rejected');
    stage=`${account.role}: dashboard scope and data`;
    assertCore(await dataOf(dashboard),account);
    await expect(page).toHaveURL(`${frontend}/dashboard`);
    await expect(page.locator('main#main-content').getByRole('heading',{name:titles[account.role]??`Welcome, ${account.name}`,exact:true})).toBeVisible();
    await expect(page.locator('header').getByText(account.name,{exact:true})).toBeVisible();
    stage=`${account.role}: populated reads`;
    if(account.role==='HOSPITAL_ADMIN') await verifyAnalytics(page,expect,account);
    if(account.role==='PATIENT') await verifyPatient(page,expect,account);
    stage=`${account.role}: logout and durable session`;
    await signOut();
    check(blocked===0 && errors===0,'Unexpected network request, mutation or page error');
    const fresh=(await sessionRows(account)).filter(r=>!before.has(r.id));
    check(fresh.length===1 && fresh[0].revokedAt && !fresh[0].reuseDetectedAt && fresh[0].lastSeenAt>fresh[0].createdAt,'Session rotation or durable revocation failed');
    console.log(`PASS ${account.role}: populated local dashboard and durable logout`);
  } finally {
    // Best effort real logout on assertion failure; never touch unrelated DB sessions.
    if(!signedOut && (await context.cookies()).some(c=>c.name==='medcore_refresh')) { try { await signOut(); } catch { console.error('A smoke-test session may remain; sign out locally before retrying.'); } }
    await context.close();
  }
}
async function main() {
  check(process.env.NODE_ENV==='development' && process.env.MEDCORE_COMPOSE_BROWSER==='true' && process.argv.length===3 && process.argv[2]==='--offline-confirmed','Explicit local offline confirmation required');
  // No Playwright debug/protocol output or trace of credentials.
  check(!process.env.DEBUG && !process.env.PWDEBUG && !process.env.NODE_DEBUG && !process.env.NODE_OPTIONS && !process.env.PLAYWRIGHT_DEBUG,'Disable debug settings before running');
  stage='protected credential read';
  const accounts=readCredentials();
  stage='local identity and service preflight';
  await preflight(accounts);
  console.log('PASS protected local credentials match the seeded database; both loopback services ready');
  const requireFrontend=createRequire(resolve(__dirname,'../../frontend/package.json'));
  stage='local browser startup';
  const { chromium, expect: playwrightExpect }=requireFrontend('@playwright/test');
  const expect=playwrightExpect.configure({timeout:20000});
  const {chromePath}=require('../dist/prescriptions/prescription-pdf.js');
  const executablePath=chromePath();
  check(executablePath==='/tmp/medcore-chromium', 'Verified sandbox launcher required');
  const browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--disable-sync','--disable-component-update','--no-first-run','--no-default-browser-check']});
  try { for(const account of accounts) await runRole(browser,expect,account); }
  finally { await browser.close(); }
  console.log('STEP 4.6e POPULATED COMPOSE BROWSER CHECK PASSED');
}
if(require.main===module) main().catch(()=>{console.error(`POPULATED COMPOSE BROWSER CHECK FAILED: ${stage}`);process.exitCode=1;});
module.exports={allowRequest,validateCredentials,assertCore};
