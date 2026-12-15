// Run only against the configured local database. All database fixtures roll back.
require('reflect-metadata');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { localConfig } = require('../prisma/local-db.cjs');
const { createDatabaseClient } = require('../dist/database/client.js');
const { loadAuthConfig } = require('../dist/auth/auth-env.js');
const { connectAuthRedis, rateKey } = require('../dist/auth/auth-redis.js');
const { AuthRuntime } = require('../dist/auth/auth-runtime.js');
const { createAuthApplication } = require('../dist/auth/http-application.js');
const { hashPassword } = require('../dist/auth/password.js');
const {
  sessionKey,
  sessionEpochKey,
} = require('../dist/auth/session-store.js');
const { RefreshCredentials } = require('../dist/auth/refresh-credential.js');
const rollback = new Error('intentional rollback');
async function main() {
  const config = {
    ...loadAuthConfig('development'),
    jwtSecret: randomBytes(32),
    csrfSecret: randomBytes(32),
    challengeSecret: randomBytes(32),
  };
  const redis = await connectAuthRedis(config);
  const db = createDatabaseClient(localConfig().app.toString());
  const cleanup = new Set();
  const creds = new RefreshCredentials(config.challengeSecret);
  let app,
    stage = 'startup';
  const password = 'FictionalIntegrationOnly9!',
    marker = `Hospital HTTP ${randomUUID()}`;
  const address = {
    line1: 'Fictional Demo Address',
    city: 'Demo City',
    state: 'Demo State',
    postalCode: '000000',
    country: 'India',
  };
  const input = { name: marker, address };
  const origin = config.allowedOrigin;
  for (const subject of ['127.0.0.1', '::ffff:127.0.0.1'])
    for (const bucket of ['api', 'auth'])
      cleanup.add(rateKey(config, bucket, subject));
  try {
    await db.$transaction(
      async (tx) => {
        const [connection] =
          await tx.$queryRaw`SELECT current_user AS username,current_database() AS db`;
        assert.deepEqual(connection, {
          username: 'medcore_app',
          db: 'medcore',
        });
        let rejectSubscriptionAudit = false;
        const database = {
          $transaction: async (work) => {
            await tx.$executeRaw`SAVEPOINT hospital_check`;
            try {
              const scopedTx = rejectSubscriptionAudit ? {
                $queryRaw: (parts, ...params) => tx.$queryRaw(parts, ...params),
                $executeRaw: (parts, ...params) => {
                  if (parts.join('?').includes('INSERT INTO "AuditLog"') && params.includes('SUBSCRIPTION_CREATED')) throw new Error('Intentional subscription audit failure');
                  return tx.$executeRaw(parts, ...params);
                },
              } : tx;
              const result = await work(scopedTx);
              await tx.$executeRaw`RELEASE SAVEPOINT hospital_check`;
              return result;
            } catch (error) {
              await tx.$executeRaw`ROLLBACK TO SAVEPOINT hospital_check`;
              await tx.$executeRaw`RELEASE SAVEPOINT hospital_check`;
              throw error;
            }
          },
        };
        const encoded = await hashPassword(password);
        const runtime = new AuthRuntime(
          config,
          database,
          redis,
          encoded,
          async () => {},
        );
        app = await createAuthApplication(runtime);
        await app.listen(0, '127.0.0.1');
        const base = await app.getUrl();
        const client = () => ({ cookies: new Map(), csrf: null, access: null });
        async function request(
          c,
          path,
          {
            method = 'GET',
            body,
            expected = 200,
            csrf = true,
            allowedOrigin = origin,
            extra = {},
          } = {},
        ) {
          const headers = { Origin: allowedOrigin, ...extra };
          if (c.cookies.size)
            headers.Cookie = [...c.cookies]
              .map(([k, v]) => `${k}=${v}`)
              .join('; ');
          if (c.access) headers.Authorization = `Bearer ${c.access}`;
          if (csrf && c.csrf) headers['X-CSRF-Token'] = c.csrf;
          if (method !== 'GET') headers['Content-Type'] = 'application/json';
          const res = await fetch(base + path, {
            method,
            headers,
            ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
          });
          assert.equal(
            res.status,
            expected,
            `${method} ${path.replace(/\/[^/]+\?/, '/resource?').split('?')[0]}`,
          );
          assert.equal(res.headers.get('cache-control'), 'no-store');
          const data = await res.json();
          for (const setCookie of res.headers.getSetCookie()) {
            const pair = setCookie.split(';')[0],
              i = pair.indexOf('='),
              key = pair.slice(0, i),
              value = pair.slice(i + 1);
            if (value) c.cookies.set(key, value);
            else c.cookies.delete(key);
            if (key === 'medcore_refresh' && value) {
              const ref = creds.parse(value);
              assert.ok(ref);
              cleanup.add(sessionKey(ref.userId, ref.sessionId));
              cleanup.add(sessionEpochKey(ref.userId));
            }
          }
          return data;
        }
        async function csrf(c) {
          c.csrf = (await request(c, '/csrf')).data.csrfToken;
        }
        async function mutate(c, path, method, body, expected = 200) {
          await csrf(c);
          return request(c, path, { method, body, expected });
        }
        async function fixture(role, tenant) {
          const id = randomUUID(),
            email = `${randomUUID()}@example.invalid`;
          await tx.$executeRaw`INSERT INTO "User" ("id","name","email","roleCode","active","emailVerifiedAt","passwordHash","updatedAt") VALUES (${id}::uuid,${'Fictional ' + role},${email},${role}::"RoleCode",true,clock_timestamp(),${encoded},clock_timestamp())`;
          if (tenant)
            await tx.$executeRaw`INSERT INTO "HospitalMembership" ("userId","hospitalId","updatedAt") VALUES (${id}::uuid,${tenant}::uuid,clock_timestamp())`;
          return { ...client(), id, email, tenant };
        }
        async function login(c) {
          const r = await mutate(c, '/auth/login', 'POST', {
            email: c.email,
            password,
          });
          assert.equal(r.data.status, 'AUTHENTICATED');
          c.access = r.data.session.accessToken;
          assert.equal(r.data.session.user.id, c.id);
        }
        const anonymous = client(),
          platform = await fixture('SUPER_ADMIN', null);
        await login(platform);
        stage = 'request validation and pending creation';
        await request(anonymous, '/hospitals', { expected: 401 });
        await request(platform, '/hospitals?limit=101', { expected: 400 });
        await request(platform, '/hospitals?page=1&page=2', { expected: 400 });
        await request(platform, '/hospitals?hospitalId=bad', { expected: 400 });
        await request(platform, '/hospitals', {
          method: 'POST',
          body: input,
          expected: 403,
          csrf: false,
        });
        await mutate(
          platform,
          '/hospitals',
          'POST',
          { ...input, status: 'VERIFIED' },
          400,
        );
        await mutate(
          platform,
          '/hospitals',
          'POST',
          { ...input, address: { ...address, role: 'SUPER_ADMIN' } },
          400,
        );
        const created = (
          await mutate(platform, '/hospitals', 'POST', input, 201)
        ).data;
        assert.deepEqual(created, {
          id: created.id,
          ...input,
          city: address.city,
          status: 'PENDING',
        });
        const target = created.id;
        const other = (
          await mutate(
            platform,
            '/hospitals',
            'POST',
            { name: marker + ' B', address },
            201,
          )
        ).data.id;
        const publicPath = `/hospitals/public?search=${encodeURIComponent(marker)}`;
        const listPath = `/hospitals?search=${encodeURIComponent(marker)}`;
        const pending = await request(
          platform,
          listPath + '&status=PENDING&limit=1&page=2',
        );
        assert.equal(pending.meta.total, 2);
        assert.equal(pending.meta.totalPages, 2);
        assert.equal(pending.data.length, 1);
        assert.equal(pending.data[0].id, other);
        assert.equal((await request(anonymous, publicPath)).meta.total, 0);
        await mutate(
          platform,
          `/hospitals/${target}/status`,
          'PATCH',
          { status: 'SUSPENDED' },
          409,
        );
        const [auditCreate] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuditLog" WHERE "hospitalId"=${target}::uuid AND "actorId"=${platform.id}::uuid AND "action"='HOSPITAL_CREATED' AND "requestId" IS NOT NULL`;
        assert.equal(auditCreate.count, 1);
        console.log(
          'PASS strict validation, CSRF, pending creation, server pagination and public-list isolation',
        );
        stage = 'edit and verify';
        const preflight = await fetch(base + `/hospitals/${target}`, {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': 'PATCH',
            'Access-Control-Request-Headers':
              'content-type,authorization,x-csrf-token',
          },
        });
        assert.equal(preflight.status, 204);
        assert.ok(
          preflight.headers
            .get('access-control-allow-methods')
            .split(',')
            .includes('PATCH'),
        );
        const updated = (
          await mutate(platform, `/hospitals/${target}`, 'PATCH', {
            name: marker + ' A',
            address: { ...address, city: 'Updated Demo City' },
          })
        ).data;
        assert.equal(updated.city, 'Updated Demo City');
        assert.equal(updated.status, 'PENDING');
        await mutate(
          platform,
          `/hospitals/${target}`,
          'PATCH',
          { status: 'VERIFIED' },
          400,
        );
        await mutate(
          platform,
          `/hospitals/${target}`,
          'PATCH',
          { address: { city: 'Incomplete' } },
          400,
        );
        assert.equal(
          (
            await mutate(platform, `/hospitals/${target}/status`, 'PATCH', {
              status: 'VERIFIED',
            })
          ).data.status,
          'VERIFIED',
        );
        await mutate(platform, `/hospitals/${target}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        await mutate(platform, `/hospitals/${other}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        const [verified] =
          await tx.$queryRaw`SELECT "verifiedAt","verifiedById" FROM "Hospital" WHERE "id"=${target}::uuid`;
        assert.ok(verified.verifiedAt && verified.verifiedById === platform.id);
        const list = await request(anonymous, publicPath);
        assert.equal(list.meta.total, 2);
        assert.deepEqual(Object.keys(list.data[0]).sort(), [
          'city',
          'id',
          'name',
        ]);
        console.log(
          'PASS edit, PATCH preflight, separate verification, verifier stamp and safe public projection',
        );
        stage = 'role scope';
        const admin = await fixture('HOSPITAL_ADMIN', target),
          adminDevice2 = {
            ...client(),
            id: admin.id,
            email: admin.email,
            tenant: target,
          },
          foreign = await fixture('HOSPITAL_ADMIN', other),
          doctor = await fixture('DOCTOR', target);
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        for (const c of [admin, adminDevice2, foreign, doctor]) await login(c);
        assert.equal(
          (await request(admin, `/hospitals/${target}`)).data.id,
          target,
        );
        await request(admin, `/hospitals/${other}`, {
          expected: 404,
          extra: { 'X-Role': 'SUPER_ADMIN', 'X-Hospital-Id': other },
        });
        await request(admin, '/hospitals', { expected: 403 });
        await request(doctor, `/hospitals/${target}`, { expected: 403 });
        await mutate(admin, '/hospitals', 'POST', input, 403);
        await mutate(
          admin,
          `/hospitals/${target}/status`,
          'PATCH',
          { status: 'SUSPENDED' },
          403,
        );
        await mutate(
          admin,
          `/hospitals/${other}`,
          'PATCH',
          { name: 'Forbidden' },
          404,
        );
        assert.equal(
          (
            await mutate(admin, `/hospitals/${target}`, 'PATCH', {
              name: marker + ' A updated',
            })
          ).data.status,
          'VERIFIED',
        );
        assert.equal(
          (await request(foreign, `/hospitals/${other}`)).data.name,
          marker + ' B',
        );
        console.log(
          'PASS own-hospital configuration and denied cross-tenant reads, writes and status changes',
        );
        stage = 'subscription billing history';
        const [dates] = await tx.$queryRaw`
          SELECT to_char(local_day - 2,'YYYY-MM-DD') AS past_start,
            to_char(local_day - 1,'YYYY-MM-DD') AS past_end,
            to_char(local_day,'YYYY-MM-DD') AS today,
            to_char(local_day + 2,'YYYY-MM-DD') AS current_end,
            to_char(local_day + 3,'YYYY-MM-DD') AS future_start,
            to_char(local_day + 4,'YYYY-MM-DD') AS future_end
          FROM (SELECT (clock_timestamp() AT TIME ZONE "timeZone")::date AS local_day FROM "Hospital" WHERE "id"=${target}::uuid) d`;
        const subs = `/hospitals/${target}/subscriptions`;
        const otherSubs = `/hospitals/${other}/subscriptions`;
        const subInput = { status: 'ACTIVE', periodStart: dates.today, periodEnd: dates.current_end, amount: '5000.01', confirmed: true };
        await request(anonymous, subs, { expected: 401 });
        await request(admin, subs, { expected: 403 });
        await request(doctor, subs, { expected: 403 });
        await request(platform, subs + '?page=1&page=2', { expected: 400 });
        await request(platform, `/hospitals/${randomUUID()}/subscriptions`, { expected: 404 });
        assert.equal((await request(platform, subs)).meta.total, 0);
        await request(platform, subs, { method: 'POST', body: subInput, csrf: false, expected: 403 });
        await mutate(admin, subs, 'POST', subInput, 403);
        await mutate(platform, subs, 'POST', { ...subInput, amount: 5000 }, 400);
        const subscription = (await mutate(platform, subs, 'POST', subInput, 201)).data;
        assert.equal(subscription.hospitalId, target);
        assert.equal(subscription.amount, '5000.01');
        assert.equal(subscription.effectiveStatus, 'ACTIVE');
        assert.equal(subscription.asOfDate, dates.today);
        const historic = (await mutate(platform, subs, 'POST', { ...subInput, periodStart: dates.past_start, periodEnd: dates.past_end, status: 'EXPIRED', amount: '0.00' }, 201)).data;
        assert.equal(historic.effectiveStatus, 'EXPIRED');
        await mutate(platform, subs, 'POST', subInput, 409);
        await mutate(platform, subs, 'POST', { ...subInput, periodStart: dates.current_end, periodEnd: dates.future_end, status: 'INACTIVE' }, 409);
        await mutate(platform, subs, 'POST', { ...subInput, periodStart: dates.future_start, periodEnd: dates.future_end }, 409);
        const foreignSub = (await mutate(platform, otherSubs, 'POST', subInput, 201)).data;
        assert.equal(foreignSub.hospitalId, other);
        assert.equal((await request(platform, otherSubs)).meta.total, 1);
        const history = await request(platform, subs + '?page=2&limit=1');
        assert.deepEqual(history.meta, { page: 2, limit: 1, total: 2, totalPages: 2 });
        assert.equal(history.data[0].id, historic.id);
        const update = { hospitalId: target, expectedStatus: subscription.status, expectedUpdatedAt: subscription.updatedAt, status: 'INACTIVE', confirmed: true };
        const subPath = `/subscriptions/${subscription.id}`;
        await mutate(admin, subPath, 'PATCH', update, 403);
        await mutate(platform, subPath, 'PATCH', { ...update, hospitalId: other }, 404);
        await mutate(platform, subPath, 'PATCH', { ...update, amount: '1.00' }, 400);
        const disabled = (await mutate(platform, subPath, 'PATCH', update)).data;
        assert.equal(disabled.status, 'INACTIVE');
        assert.equal(disabled.effectiveStatus, 'INACTIVE');
        assert.equal(disabled.amount, subscription.amount);
        assert.equal(disabled.createdAt, subscription.createdAt);
        assert.ok(disabled.updatedAt > subscription.updatedAt);
        await mutate(platform, subPath, 'PATCH', update, 409);
        await request(admin, '/auth/me');
        assert.equal((await request(admin, `/hospitals/${target}`)).data.status, 'VERIFIED');
        rejectSubscriptionAudit = true;
        try {
          await mutate(platform, subs, 'POST', { ...subInput, periodStart: dates.future_start, periodEnd: dates.future_end, status: 'INACTIVE' }, 503);
        } finally { rejectSubscriptionAudit = false; }
        assert.equal((await request(platform, subs)).meta.total, 2);
        const [subAudit] = await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuditLog" WHERE "hospitalId"=${target}::uuid AND "entityType"='HospitalSubscription' AND "actorId"=${platform.id}::uuid AND "action" IN ('SUBSCRIPTION_CREATED','SUBSCRIPTION_STATUS_CHANGED')`;
        assert.equal(subAudit.count, 3);
        console.log('PASS subscription record scope, immutable periods, pagination, expiry, stale revision, no access gating and audit rollback');
        stage = 'persistent notification inbox';
        async function insertInboxFixture(recipient, channel = 'IN_APP', deliveryStatus = 'SENT', alreadyRead = false) {
          const id = randomUUID(), deliveryId = randomUUID(), linked = randomUUID();
          await tx.$executeRaw`INSERT INTO "Notification" ("id","userId","hospitalId","type","title","message","linkedEntityType","linkedEntityId","createdAt","readAt") VALUES (${id}::uuid,${recipient.id}::uuid,${recipient.tenant}::uuid,'TEST_NOTICE','Fictional notice','Review demo record.','Appointment',${linked}::uuid,clock_timestamp()-interval '1 minute',CASE WHEN ${alreadyRead}::boolean THEN clock_timestamp() ELSE NULL END)`;
          await tx.$executeRaw`INSERT INTO "NotificationDelivery" ("id","hospitalId","notificationId","channel","status","attempts","sentAt","updatedAt") VALUES (${deliveryId}::uuid,${recipient.tenant}::uuid,${id}::uuid,${channel}::"DeliveryChannel",${deliveryStatus}::"DeliveryStatus",1,CASE WHEN ${deliveryStatus}::text='SENT' THEN clock_timestamp() ELSE NULL END,clock_timestamp())`;
          return { id, linked };
        }
        const ownNotice = await insertInboxFixture(admin), readNotice = await insertInboxFixture(admin, 'IN_APP', 'SENT', true), otherUserNotice = await insertInboxFixture(doctor), foreignNotice = await insertInboxFixture(foreign), platformNotice = await insertInboxFixture(platform), emailNotice = await insertInboxFixture(admin, 'EMAIL'), pendingNotice = await insertInboxFixture(admin, 'IN_APP', 'PENDING');
        const inboxPath = '/notifications/me';
        await request(anonymous, inboxPath, { expected: 401 });
        const ownInbox = await request(admin, inboxPath);
        assert.equal(ownInbox.unreadCount, 1);
        assert.equal(ownInbox.meta.total, 2);
        assert.deepEqual(new Set(ownInbox.data.map(n => n.id)), new Set([ownNotice.id, readNotice.id]));
        assert.ok(ownInbox.data.every(n => !('userId' in n) && !('hospitalId' in n) && !('providerReference' in n)));
        assert.deepEqual((await request(doctor, inboxPath)).data.map(n => n.id), [otherUserNotice.id]);
        assert.deepEqual((await request(foreign, inboxPath)).data.map(n => n.id), [foreignNotice.id]);
        assert.deepEqual((await request(platform, inboxPath)).data.map(n => n.id), [platformNotice.id]);
        const unread = await request(admin, inboxPath + '?unreadOnly=true&limit=1&type=TEST_NOTICE&search=fictional');
        assert.equal(unread.meta.total, 1); assert.equal(unread.data[0].id, ownNotice.id); assert.deepEqual(unread.data[0].linkedEntity, { type: 'Appointment', id: ownNotice.linked });
        const onlyRead = await request(admin, inboxPath + '?readOnly=true'); assert.equal(onlyRead.data[0].id, readNotice.id); assert.equal(onlyRead.unreadCount, 1);
        assert.equal((await request(admin, inboxPath + '?search=%25')).meta.total, 0);
        await request(admin, inboxPath + '?hospitalId=' + other, { expected: 400 });
        await request(admin, inboxPath + '?unreadOnly=true&readOnly=true', { expected: 400 });
        await request(admin, inboxPath + '?page=1&page=2', { expected: 400 });
        const ownMark = '/notifications/' + ownNotice.id;
        for (const n of [otherUserNotice, foreignNotice, platformNotice, emailNotice, pendingNotice]) await mutate(admin, '/notifications/' + n.id, 'PATCH', { read: true }, 404);
        await mutate(platform, ownMark, 'PATCH', { read: true }, 404);
        await request(admin, ownMark, { method: 'PATCH', body: { read: true }, expected: 403, csrf: false });
        await mutate(admin, ownMark, 'PATCH', { read: 'true' }, 400);
        const marked = (await mutate(admin, ownMark, 'PATCH', { read: true })).data;
        assert.ok(marked.readAt); assert.equal((await request(adminDevice2, inboxPath)).unreadCount, 0);
        assert.equal((await mutate(adminDevice2, ownMark, 'PATCH', { read: true })).data.readAt, marked.readAt);
        const cleared = (await mutate(adminDevice2, ownMark, 'PATCH', { read: false })).data;
        assert.ok(!('readAt' in cleared)); assert.equal((await request(admin, inboxPath)).unreadCount, 1);
        const [delivery] = await tx.$queryRaw`SELECT "status"::text AS status,"attempts" FROM "NotificationDelivery" WHERE "notificationId"=${ownNotice.id}::uuid`;
        assert.deepEqual(delivery, { status: 'SENT', attempts: 1 });
        console.log('PASS persistent notification inbox, recipient and tenant isolation, channel exclusion, unread count, filters, CSRF and cross-device read state');
        stage = 'own notification delivery status';
        // Only the existing owned in-app notice can expose its delivery states.
        await tx.$executeRaw`INSERT INTO "NotificationDelivery" ("id","hospitalId","notificationId","channel","status","attempts","updatedAt") VALUES (${randomUUID()}::uuid,${target}::uuid,${ownNotice.id}::uuid,'EMAIL','UNAVAILABLE',0,clock_timestamp()),(${randomUUID()}::uuid,${target}::uuid,${ownNotice.id}::uuid,'SMS','PENDING',1,clock_timestamp())`;
        await request(anonymous, ownMark, { expected: 401 });
        await request(admin, ownMark + '?userId=' + doctor.id, { expected: 400 });
        await request(admin, '/notifications/invalid', { expected: 400 });
        for (const n of [otherUserNotice, foreignNotice, platformNotice, emailNotice, pendingNotice]) await request(admin, '/notifications/' + n.id, { expected: 404 });
        for (const c of [doctor, foreign, platform]) await request(c, ownMark, { expected: 404 });
        const detail = (await request(admin, ownMark)).data;
        assert.deepEqual(detail.notification, cleared);
        const deliveries = Object.fromEntries(detail.deliveries.map(d => [d.channel,d]));
        assert.equal(Object.keys(deliveries).length, 3);
        assert.deepEqual(deliveries.EMAIL, { channel: 'EMAIL', status: 'UNAVAILABLE', attempts: 0 });
        assert.deepEqual(deliveries.SMS, { channel: 'SMS', status: 'PENDING', attempts: 1 });
        assert.equal(deliveries.IN_APP.status, 'SENT'); assert.equal(deliveries.IN_APP.attempts, 1); assert.ok(deliveries.IN_APP.sentAt);
        assert.ok(detail.deliveries.every(d => Object.keys(d).every(k => ['channel','status','attempts','sentAt'].includes(k))));
        await tx.$executeRaw`UPDATE "NotificationDelivery" SET "status"='SENT',"attempts"=2,"sentAt"=clock_timestamp(),"updatedAt"=clock_timestamp(),"providerReference"='fictional-provider-receipt' WHERE "notificationId"=${ownNotice.id}::uuid AND "hospitalId"=${target}::uuid AND "channel"='SMS'`;
        const latest = (await request(adminDevice2, ownMark)).data;
        assert.deepEqual(latest.notification, cleared);
        const sent = latest.deliveries.find(d => d.channel === 'SMS');
        assert.deepEqual(Object.keys(sent).sort(), ['attempts','channel','sentAt','status']);
        assert.equal(sent.status,'SENT'); assert.equal(sent.attempts,2); assert.ok(sent.sentAt);
        assert.equal((await request(platform, '/notifications/' + platformNotice.id)).data.notification.id, platformNotice.id);
        assert.equal((await request(admin, inboxPath)).unreadCount,1);
        console.log('PASS exact owned notification delivery status, persisted provider acceptance, offline attempts, external-only exclusion, read-only behavior and tenant isolation');
        stage = 'mark entire own inbox read';
        const readAllPath = '/notifications/read-all';
        await request(admin, readAllPath, { method: 'POST', body: { confirmed: true }, expected: 403, csrf: false });
        await mutate(admin, readAllPath, 'POST', { confirmed: false }, 400);
        await mutate(admin, readAllPath, 'POST', { confirmed: true, userId: doctor.id }, 400);
        const originalReadAt = onlyRead.data[0].readAt;
        assert.deepEqual((await mutate(admin, readAllPath, 'POST', { confirmed: true })).data, { updated: 1 });
        assert.deepEqual((await mutate(adminDevice2, readAllPath, 'POST', { confirmed: true })).data, { updated: 0 });
        const allRead = await request(adminDevice2, inboxPath);
        assert.equal(allRead.unreadCount, 0);
        assert.equal(allRead.data.find(n => n.id === readNotice.id).readAt, originalReadAt);
        for (const other of [doctor, foreign, platform]) assert.equal((await request(other, inboxPath)).unreadCount, 1);
        const hiddenIds = [emailNotice.id, pendingNotice.id];
        const hidden = await tx.$queryRaw`SELECT "readAt" FROM "Notification" WHERE "id" IN (${hiddenIds[0]}::uuid,${hiddenIds[1]}::uuid)`;
        assert.equal(hidden.length, 2); assert.ok(hidden.every(n => n.readAt === null));
        console.log('PASS atomic mark-all read, account and tenant scope, external-only exclusion, preserved read timestamps and CSRF');
        stage = 'suspend and reverify';
        await mutate(platform, `/hospitals/${target}/status`, 'PATCH', {
          status: 'SUSPENDED',
        });
        const [revoked] =
          await tx.$queryRaw`SELECT count(*)::int AS count FROM "AuthSession" WHERE "userId"=${admin.id}::uuid AND "revokedAt" IS NOT NULL`;
        assert.equal(revoked.count, 2);
        await request(admin, '/auth/me', { expected: 401 });
        await request(admin, '/notifications/me', { expected: 401 });
        await request(admin, ownMark, { expected: 401 });
        await request(doctor, '/auth/me', { expected: 401 });
        await request(foreign, '/auth/me');
        await request(platform, '/auth/me');
        assert.deepEqual(
          (await request(anonymous, publicPath)).data.map((row) => row.id),
          [other],
        );
        const registerEmail = `${randomUUID()}@example.invalid`;
        cleanup.add(
          runtime.delivery.mailbox('EMAIL_VERIFICATION', registerEmail),
        );
        const registration = {
          name: 'Fictional Patient',
          email: registerEmail,
          password,
          hospitalId: target,
          dateOfBirth: '2000-01-01',
          sex: 'unknown',
          consent: true,
        };
        // Registration must not create a patient in a suspended hospital. Re-enable deferred identity checks for the later registration transaction.
        await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
        await mutate(anonymous, '/auth/register', 'POST', registration, 409);
        await mutate(platform, `/hospitals/${target}/status`, 'PATCH', {
          status: 'VERIFIED',
        });
        await request(admin, '/auth/me', { expected: 401 });
        await request(adminDevice2, '/auth/me', { expected: 401 });
        await mutate(adminDevice2, '/auth/refresh', 'POST', {}, 401);
        await request(foreign, '/auth/me');
        const fresh = {
          ...client(),
          id: admin.id,
          email: admin.email,
          tenant: target,
        };
        await login(fresh);
        await request(fresh, '/auth/me');
        const registered = await mutate(
          anonymous,
          '/auth/register',
          'POST',
          registration,
          201,
        );
        assert.ok(registered.data.challengeId);
        await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
        const events =
          await tx.$queryRaw`SELECT "action",count(*)::int AS count FROM "AuditLog" WHERE "hospitalId"=${target}::uuid AND "entityType"='Hospital' GROUP BY "action"`;
        assert.deepEqual(
          Object.fromEntries(events.map((row) => [row.action, row.count])),
          {
            HOSPITAL_CREATED: 1,
            HOSPITAL_UPDATED: 2,
            HOSPITAL_VERIFIED: 2,
            HOSPITAL_SUSPENDED: 1,
          },
        );
        console.log(
          'PASS durable all-device revocation, no resurrection, unaffected tenant, registration gating and audit',
        );
        throw rollback;
      },
      { timeout: 120000, maxWait: 10000 },
    );
  } catch (error) {
    if (error !== rollback) {
      console.error(
        `Hospital HTTP integration failed at ${stage}. No secrets logged.`,
      );
      process.exitCode = 1;
    } else
      console.log(
        'All hospital HTTP checks passed; temporary database fixtures rolled back.',
      );
  } finally {
    try {
      if (app) await app.close();
    } finally {
      try {
        if (cleanup.size) await redis.del([...cleanup]);
      } finally {
        if (redis.isOpen) redis.destroy();
        await db.$disconnect();
      }
    }
  }
}
main().catch(() => {
  console.error('Hospital HTTP integration failed. No secrets logged.');
  process.exitCode = 1;
});
