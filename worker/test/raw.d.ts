// Vite `?raw` imports (used to load openapi/v2.yaml in tests).
declare module "*?raw" {
  const content: string;
  export default content;
}
