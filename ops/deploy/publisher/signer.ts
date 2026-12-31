import { createPrivateKey, sign } from "node:crypto";
import { check, configuration, input } from "./operator.ts";

function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function jwt() {
  const { pins } = configuration();
  const { appId } = pins;
  const now = Math.floor(Date.now() / 1000);
  const iat = Number(process.argv[3]);
  const exp = iat + 540;
  check(process.argv.length === 5 && process.argv[2] === String(appId) &&
    Number.isSafeInteger(iat) && process.argv[3] === String(iat) && process.argv[4] === String(exp) &&
    iat <= now - 60 && iat >= now - 63);
  const key = createPrivateKey(input("/etc/omnislash-publisher/app.pem").data);
  check(key.asymmetricKeyType === "rsa");
  const claims = encode({ alg: "RS256", typ: "JWT" }) + "." + encode({ iat, exp, iss: appId });
  return claims + "." + sign("RSA-SHA256", Buffer.from(claims), key).toString("base64url");
}

if (import.meta.main) {
  try {
    process.stdout.write(jwt());
  } catch {
    process.exitCode = 1;
  }
}
