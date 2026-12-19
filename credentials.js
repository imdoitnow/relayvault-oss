import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, writeFileSync, unlinkSync } from "node:fs";

function derive(password, salt) {
  return scryptSync(password, salt, 32, {
    N: 65536,
    r: 8,
    p: 2,
    maxmem: 96 * 1024 * 1024,
  });
}

function encode(password) {
  const salt = randomBytes(16);
  return Buffer.concat([salt, derive(password, salt)]);
}

export function initializePassword(file, password) {
  if (password.trim().length < 16) throw Error("Short password");
  writeFileSync(file, encode(password), {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
}

export function passwordStore(file) {
  let record = readFileSync(file);
  if (record.length !== 48) throw Error("Invalid credentials");
  return {
    verify(password) {
      return (
        typeof password === "string" &&
        password.length <= 1024 &&
        timingSafeEqual(
          derive(password, record.subarray(0, 16)),
          record.subarray(16),
        )
      );
    },
    replaceAfter(password, beforeCommit) {
      const next = encode(password);
      const tmp = file + "." + randomBytes(12).toString("hex");
      writeFileSync(tmp, next, { mode: 0o600, flag: "wx", flush: true });
      try {
        beforeCommit();
        renameSync(tmp, file);
      } catch (e) {
        unlinkSync(tmp);
        throw e;
      }
      record = next;
    },
  };
}
