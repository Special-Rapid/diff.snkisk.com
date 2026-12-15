import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import { admin } from "../src/admin.ts";

const origin = "https://example.org";
const issuer = "https://demo.cloudflareaccess.com";
const email = "owner@example.org";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const sign = (claims = {}, key = privateKey) => new SignJWT({
  email, type:"app", iss:issuer, aud:["dashboard"], sub:"owner",
  exp:Math.floor(Date.now()/1000)+120, ...claims,
}).setProtectedHeader({alg:"RS256"}).sign(key);
const valid = await sign();
function fixture() {
  const writes = [];
  const settings = { APP_ORIGIN:origin, ADMIN_ISSUER:issuer, ADMIN_AUD:"dashboard",
    ADMIN_EMAIL:email, UI_MODE:{put:async (...args) => { writes.push(args); }} };
  const send = ({token=valid, from=origin, mode="classic", method="POST", url=origin+"/admin"}={}) =>
    admin(new Request(url,{method,headers:{"Cf-Access-Jwt-Assertion":token,
      "X-UI-Mode":mode, Origin:from}}), settings, 'nonce="NONCE"',async () => publicKey);
  return {send,settings,writes};
}

test("Access identity and app configuration are required even for the HTML", async () => {
  const {send, settings, writes} = fixture();
  for (const token of ["", "bad", await sign({iss:"other"}), await sign({aud:["other"]}),
    await sign({exp:1}),await sign({nbf:9999999999}),await sign({email:"other@example.org"}),
    await sign({type:"org"}),await sign({},(await generateKeyPair("RS256")).privateKey)]) {
    for (const method of ["GET","POST"]) assert.equal((await send({method,token})).status,403);
  }
  delete settings.ADMIN_AUD;
  assert.equal((await send()).status,403);
  assert.deepEqual(writes,[]);
});

test("owner reads uncached HTML and can only replace the fixed key from this origin",async () => {
  const {send,writes,settings} = fixture();
  const page = await send({method:"GET"});
  assert.equal(page.status,200);
  assert.match(page.headers.get("cache-control"),/no-store/);
  const nonce = (await page.text()).split('"')[1];
  assert.match(nonce,/^[a-f0-9]{32}$/);
  assert.ok(page.headers.get("content-security-policy").includes("nonce-"+nonce));
  for (const args of [{from:"null"},{from:"https://other.example.org"},{method:"PUT"},
    {url:"https://other.example.org/admin"},{url:origin+"/admin/"}]) assert.equal((await send(args)).status,403);
  assert.equal((await send({mode:"other"})).status,400);
  assert.deepEqual(writes,[]);
  for (const mode of ["split","per-load","random","random","classic"]) assert.equal((await send({mode})).status,204);
  assert.deepEqual(writes,["split","per-load","random","random","classic"].map(mode=>["mode",mode]));
  settings.UI_MODE.put = async () => { throw Error("storage unavailable"); };
  assert.equal((await send()).status,503);
});
