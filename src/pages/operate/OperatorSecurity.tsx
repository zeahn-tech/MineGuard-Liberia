// ---------------------------------------------------------------------------
// OPERATOR / REGISTRY ACCOUNT SECURITY — one implementation, shared.
// The MFA (authenticator) and password-change surface lives in src/pages/Security.tsx. This file
// exists only so the operator and registry shells keep their own route entry; it used to be a
// 320-line copy of the staff page that differed in nothing but a comment and a function name.
// ---------------------------------------------------------------------------
export { default } from "@/pages/Security";
