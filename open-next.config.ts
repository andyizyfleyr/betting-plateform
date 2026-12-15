import { defineCloudflareConfig } from "@opennextjs/cloudflare";

/**
 * Pas de cache ISR/tag à persister : les pages sont `force-dynamic` et les
 * réponses publiques utilisent leurs propres en-têtes de cache. On garde donc
 * la configuration par défaut de l'adapter.
 */
export default defineCloudflareConfig();
