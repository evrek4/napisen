// Cloud Storage güvenlik kuralı testleri — emülatör gerektirir: npm run test:rules
import { readFileSync } from 'node:fs';
import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
import { ref, uploadBytes, getBytes, deleteObject, listAll } from 'firebase/storage';

// Her test kendi dosya kimliğini kullanır (testler birbirinin parçalarını görmesin)
let FILE;
let seq = 0;
let env;
const st = (email, verified = true) =>
  email ? env.authenticatedContext(email, { email, email_verified: verified }).storage() : env.unauthenticatedContext().storage();

const put = (who, path, { from = who, to = 'b@x.com', size = 100, contentType = 'application/octet-stream' } = {}, verified) =>
  uploadBytes(ref(st(who, verified), path), new Uint8Array(size), { contentType, customMetadata: { from, to } });

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-napisen',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    storage: { rules: readFileSync('storage.rules', 'utf8') },
  });
});
afterAll(() => env?.cleanup());

beforeEach(async () => {
  FILE = 'f_' + String(++seq).padStart(32, '0');
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore();
    for (const email of ['a@x.com', 'b@x.com', 'c@x.com', 'banned@x.com']) {
      await setDoc(doc(db, 'users', email), { email });
    }
    await setDoc(doc(db, 'bans', 'banned@x.com'), { reason: 'x' });
    await setDoc(doc(db, 'blocks', 'c@x.com', 'list', 'a@x.com'), { at: 1 });
  });
});

describe('dosya parçaları', () => {
  it('gönderen yükler; gönderen ve alıcı okur; üçüncü kişi okuyamaz', async () => {
    await assertSucceeds(put('a@x.com', `files/${FILE}/0`));
    await assertSucceeds(getBytes(ref(st('a@x.com'), `files/${FILE}/0`)));
    await assertSucceeds(getBytes(ref(st('b@x.com'), `files/${FILE}/0`)));
    await assertFails(getBytes(ref(st('c@x.com'), `files/${FILE}/0`)));
    await assertFails(getBytes(ref(st(null), `files/${FILE}/0`)));
    await assertFails(getBytes(ref(st('b@x.com', false), `files/${FILE}/0`)));
  });

  it('kimse listeleyemez', async () => {
    await assertSucceeds(put('a@x.com', `files/${FILE}/0`));
    await assertFails(listAll(ref(st('a@x.com'), `files/${FILE}`)));
    await assertFails(listAll(ref(st('b@x.com'), 'files')));
  });

  it('başkası adına, kendine, kayıtsız kişiye veya girişsiz yüklenemez', async () => {
    await assertFails(put('a@x.com', `files/${FILE}/0`, { from: 'c@x.com' }));
    await assertFails(put('a@x.com', `files/${FILE}/0`, { to: 'a@x.com' }));
    await assertFails(put('a@x.com', `files/${FILE}/0`, { to: 'nobody@x.com' }));
    await assertFails(put(null, `files/${FILE}/0`, { from: 'a@x.com' }));
    await assertFails(put('a@x.com', `files/${FILE}/0`, {}, false));
  });

  it('askıdaki hesap yükleyemez/okuyamaz; askıdaki kişiye ve engelleyene yüklenemez', async () => {
    await assertFails(put('banned@x.com', `files/${FILE}/0`));
    await assertFails(put('a@x.com', `files/${FILE}/0`, { to: 'banned@x.com' }));
    await assertFails(put('a@x.com', `files/${FILE}/0`, { to: 'c@x.com' })); // c, a'yı engelledi
    await assertSucceeds(put('b@x.com', `files/${FILE}/1`, { to: 'c@x.com' }));
  });

  it('boyut, tür ve yol biçimi sınırlıdır', async () => {
    await assertSucceeds(put('a@x.com', `files/${FILE}/0`, { size: 4 * 1024 * 1024 + 28 }));
    await assertFails(put('a@x.com', `files/${FILE}/1`, { size: 4 * 1024 * 1024 + 65 }));
    await assertFails(put('a@x.com', `files/${FILE}/1`, { contentType: 'text/html' }));
    await assertFails(put('a@x.com', `files/${FILE}/01`));
    await assertFails(put('a@x.com', `files/${FILE}/x`));
    await assertFails(put('a@x.com', `files/${FILE}/1234567`));
    await assertFails(put('a@x.com', 'files/kisa/0'));
    await assertFails(put('a@x.com', `baska/${FILE}/0`));
    await assertFails(put('a@x.com', `files/${FILE}/0/ek`));
  });

  it('parçayı yalnızca kendi göndereni yeniden yazabilir', async () => {
    await assertSucceeds(put('a@x.com', `files/${FILE}/0`));
    await assertSucceeds(put('a@x.com', `files/${FILE}/0`)); // yarıda kalan yüklemenin tekrarı
    await assertFails(put('b@x.com', `files/${FILE}/0`, { to: 'a@x.com' }));
    await assertFails(put('c@x.com', `files/${FILE}/0`, { to: 'b@x.com' }));
  });

  it('yalnızca gönderen ve alıcı silebilir', async () => {
    await assertSucceeds(put('a@x.com', `files/${FILE}/0`));
    await assertSucceeds(put('a@x.com', `files/${FILE}/1`));
    await assertFails(deleteObject(ref(st('c@x.com'), `files/${FILE}/0`)));
    await assertSucceeds(deleteObject(ref(st('b@x.com'), `files/${FILE}/0`)));
    await assertSucceeds(deleteObject(ref(st('a@x.com'), `files/${FILE}/1`)));
  });
});
