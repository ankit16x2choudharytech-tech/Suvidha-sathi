const encoder = new TextEncoder();
function toBase64(bytes: Uint8Array): string { let binary="";for(const byte of bytes)binary+=String.fromCharCode(byte);return btoa(binary); }
function fromBase64(value: string): Uint8Array { return Uint8Array.from(atob(value),char=>char.charCodeAt(0)); }
async function encryptionKey(secret: string, tenantId: string) {
  if (!secret || secret.length < 32) throw new Error("AUTH_SECRET must contain at least 32 characters.");
  const material=await crypto.subtle.importKey("raw",encoder.encode(secret),"HKDF",false,["deriveKey"]);
  return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:encoder.encode("suvidha-sathi:gateway:v1"),info:encoder.encode(tenantId)},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
export async function encryptCredentials(secret:string,tenantId:string,credentials:{keySecret:string;webhookSecret:string}):Promise<string>{
  const iv=crypto.getRandomValues(new Uint8Array(12));const key=await encryptionKey(secret,tenantId);
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:encoder.encode(`razorpay:${tenantId}:v1`)},key,encoder.encode(JSON.stringify(credentials)));
  return `${toBase64(iv)}.${toBase64(new Uint8Array(encrypted))}`;
}
export async function decryptCredentials(secret:string,tenantId:string,ciphertext:string):Promise<{keySecret:string;webhookSecret:string}>{
  const [ivText,dataText,extra]=ciphertext.split(".");if(!ivText||!dataText||extra)throw new Error("Stored payment credentials are invalid.");
  const key=await encryptionKey(secret,tenantId);const ivSource=fromBase64(ivText);const dataSource=fromBase64(dataText);const iv=new Uint8Array(ivSource.length);iv.set(ivSource);const encrypted=new Uint8Array(dataSource.length);encrypted.set(dataSource);const aad=encoder.encode(`razorpay:${tenantId}:v1`);const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv,additionalData:aad},key,encrypted);
  const value=JSON.parse(new TextDecoder().decode(plain)) as Partial<{keySecret:string;webhookSecret:string}>;
  if(typeof value.keySecret!=="string"||typeof value.webhookSecret!=="string")throw new Error("Stored payment credentials are incomplete.");return {keySecret:value.keySecret,webhookSecret:value.webhookSecret};
}
export async function hmacSha256Hex(secret:string,message:string):Promise<string>{const key=await crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);const signature=await crypto.subtle.sign("HMAC",key,encoder.encode(message));return Array.from(new Uint8Array(signature),byte=>byte.toString(16).padStart(2,"0")).join("");}
export function constantTimeHexEqual(a:string,b:string):boolean{if(!/^[a-f0-9]{64}$/i.test(a)||!/^[a-f0-9]{64}$/i.test(b))return false;let diff=0;for(let i=0;i<64;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;}
