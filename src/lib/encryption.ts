// Payload/cookie obfuscation shared with the backend. Gotcha: this is a simple
// XOR-with-key + Base64 scheme, not real cryptography — don't store secrets with it.
import CryptoJS from "crypto-js";
import { getCookie, setCookie, setCookieForOneYear } from "./cookie";

const Securitykey = import.meta.env.VITE_APP_ENCRYPT_KEY || "";

/** Encryption level (sent as the `elevel` header) → whether object keys and/or values are encrypted. */
export const eLevel: any = {
  0: { key: false, value: false },
  1: { key: false, value: true },
  2: { key: true, value: true },
  3: { key: true, value: false },
};

/** XOR a string with the env key, then Base64-encode it. */
export const encrypt = (text: any) => {
  let encrypted = "";
  for (let i = 0; i < text.length; i++) {
    encrypted += String.fromCharCode(
      text.charCodeAt(i) ^ Securitykey.charCodeAt(i % Securitykey.length)
    );
  }
  return CryptoJS.enc.Base64.stringify(CryptoJS.enc.Latin1.parse(encrypted));
};

/** Reverse of `encrypt`: Base64-decode, then XOR with the env key. */
export const decrypt = (encryptedText: any) => {
  const decoded = CryptoJS.enc.Base64.parse(encryptedText).toString(
    CryptoJS.enc.Latin1
  );
  let decrypted = "";
  for (let i = 0; i < decoded.length; i++) {
    decrypted += String.fromCharCode(
      decoded.charCodeAt(i) ^ Securitykey.charCodeAt(i % Securitykey.length)
    );
  }
  return decrypted;
};

/** Recursively encrypt an object's keys/values per `keyLevel`. Only strings (and Dates) get encrypted. */
export const encryptObject = (obj: any, keyLevel: any) => {
  const encryptedObject: any = {};
  const isKeyEncrypted = keyLevel["key"];
  const isValueEncrypted = keyLevel["value"];

  for (const [key, value] of Object.entries(obj)) {
    const encryptedKey = isKeyEncrypted ? encrypt(key) : key;

    if (Array.isArray(value)) {
      encryptedObject[encryptedKey] = encryptArrayOfObjects(value, keyLevel);
    } else if (value instanceof Date) {
      const encryptedValue = isValueEncrypted
        ? encrypt(value.toISOString())
        : value.toISOString();
      encryptedObject[encryptedKey] = encryptedValue;
    } else if (typeof value === "object" && value !== null) {
      encryptedObject[encryptedKey] = encryptObject(value, keyLevel);
    } else if (typeof value === "string") {
      const encryptedValue = isValueEncrypted ? encrypt(value) : value;
      encryptedObject[encryptedKey] = encryptedValue;
    } else {
      encryptedObject[encryptedKey] = value;
    }
  }
  return encryptedObject;
};

/** Array version of encryptObject (handles nested arrays). */
export const encryptArrayOfObjects = (arr: any, keyLevel: any) => {
  return arr.map((item: any) => {
    if (Array.isArray(item)) {
      return encryptArrayOfObjects(item, keyLevel);
    } else if (typeof item === "object" && item !== null) {
      return encryptObject(item, keyLevel);
    } else if (typeof item === "string" && keyLevel["value"]) {
      return encrypt(item);
    } else {
      return item;
    }
  });
};

/** Recursively decrypt an API response object per `keyLevel`. */
export const decryptObject = (obj: any, keyLevel: any) => {
  const decryptedObject: any = {};
  const isKeyEncrypted = keyLevel["key"];
  const isValueEncrypted = keyLevel["value"];

  for (const [key, value] of Object.entries(obj)) {
    const decryptedKey = isKeyEncrypted ? decrypt(key) : key;

    if (Array.isArray(value)) {
      decryptedObject[decryptedKey] = decryptArrayOfObjects(value, keyLevel);
    } else if (typeof value === "object" && value !== null) {
      decryptedObject[decryptedKey] = decryptObject(value, keyLevel);
    } else if (typeof value === "string") {
      decryptedObject[decryptedKey] = isValueEncrypted ? decrypt(value) : value;
    } else {
      decryptedObject[decryptedKey] = value;
    }
  }
  return decryptedObject;
};

/** Array version of decryptObject. */
export const decryptArrayOfObjects = (arr: any, keyLevel: any) => {
  return arr.map((item: any) => {
    if (Array.isArray(item)) {
      return decryptArrayOfObjects(item, keyLevel);
    } else if (typeof item === "object" && item !== null) {
      return decryptObject(item, keyLevel);
    } else if (typeof item === "string" && keyLevel["value"]) {
      return decrypt(item);
    } else {
      return item;
    }
  });
};

/** JSON-stringify any value and encrypt it into one string. */
export const encryptState = (data: any) => {
  const jsonString = JSON.stringify(data);
  return encrypt(jsonString);
};

/** Decrypt and JSON.parse — throws on bad input. */
export const decryptState = (data: any) => {
  const decryptedText = decrypt(data);
  return JSON.parse(decryptedText);
};

/** Encrypt data for use in a URL param (URI-encoded). Returns undefined on error. */
export const encryptUrlData = (data: Object) => {
  try {
    return encodeURIComponent(encryptState(data));
  } catch (error) {
    console.log("URL Encryption Error", error);
    return;
  }
};

/** Reverse of encryptUrlData; returns {} on missing or bad data. */
export const decryptUrlData = (data: any) => {
  try {
    return data ? decryptState(decodeURIComponent(data)) : {};
  } catch (error) {
    console.error("Failed to decrypt URL data:", error);
    return {};
  }
};

/** Read a cookie whose name AND value are encrypted; returns the plain value (e.g. "token"). */
export const getEncodedCookie = (key: any) => {
  const encryptedKey = encodeURIComponent(encrypt(key));
  const cookie = getCookie(encryptedKey);
  return cookie && decrypt(cookie);
};

/** Same lookup as getEncodedCookie but returns the still-encrypted value. */
export const getEncryptedCookieValue = (key: any) => {
  const encryptedKey = encodeURIComponent(encrypt(key));
  const cookie = getCookie(encryptedKey);
  return cookie && cookie;
};

/** Return the value, or "" when it is empty/null/undefined. */
export const checkValue = (value: any) => {
  if (value != "" && value != null && value != undefined) {
    return value;
  } else {
    return "";
  }
};

/** Session cookie with encrypted name and value; objects are JSON-stringified first. */
export const setEncodedCookie = (key: any, value: any) => {
  let formattedValue;
  switch (typeof value) {
    case "object":
      formattedValue = JSON.stringify(value);
      break;
    case "number":
      formattedValue = String(value);
      break;
    default:
      formattedValue = value;
      break;
  }
  setCookie(encrypt(key), encrypt(formattedValue), {});
};

/** Same as setEncodedCookie but persists for one year. */
export const setEncodedCookieOneYear = (key: any, value: any) => {
  let formattedValue;
  switch (typeof value) {
    case "object":
      formattedValue = JSON.stringify(value);
      break;
    case "number":
      formattedValue = String(value);
      break;
    default:
      formattedValue = value;
      break;
  }
  setCookieForOneYear(encrypt(key), encrypt(formattedValue));
};
