// Enregistre `after()` de Next.js dans le registre partagé. Importé par les
// modules purement serveurs (db, middleware) ; jamais par un composant client.
import { after } from "next/server";
import { registerAfterScheduler } from "./after-registry";

registerAfterScheduler((task) => {
  after(task);
});
