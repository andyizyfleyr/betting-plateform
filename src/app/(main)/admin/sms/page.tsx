import { redirect } from "next/navigation";

/**
 * Alias pratique : `/admin/sms` redirige vers la page réelle
 * `/admin/sms-payments`. Les notifications push admin et les liens partagés
 * utilisent ce chemin court, qui doit donc répondre.
 */
export default function AdminSmsAliasPage() {
  redirect("/admin/sms-payments");
}
