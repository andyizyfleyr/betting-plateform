import { useEffect } from "react";
import { useApp } from "@/context/app-context";
import { useRouter } from "@/lib/router";
import {
  enableAdminPush,
  loadAdminNotifications,
  storedAdminPushToken,
} from "@/lib/admin-push";

/**
 * Notifications de l'app admin.
 *
 * Contrairement à l'app joueur, aucune inscription automatique n'a lieu : la
 * carte « Alertes push » de l'onglet SMS pilote l'opt-in. Ici on se contente de
 * réenregistrer en silence un jeton déjà connu (le serveur peut l'avoir purgé
 * après un `DeviceNotRegistered`) et d'ouvrir la console sur notification.
 */
export function PushCoordinator() {
  const { user } = useApp();
  const router = useRouter();

  useEffect(() => {
    if (!user) return;
    void (async () => {
      const token = await storedAdminPushToken();
      if (!token) return;
      await enableAdminPush(false).catch(() => {});
    })();
  }, [user?.id]);

  useEffect(() => {
    const n = loadAdminNotifications();
    if (!n) return;
    n.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      }),
    });
    const open = (response: import("expo-notifications").NotificationResponse) => {
      const path = response.notification.request.content.data?.path;
      // Seule la console admin existe dans cette application.
      if (typeof path === "string" && path.startsWith("/admin")) router.push("/admin");
    };
    const subscription = n.addNotificationResponseReceivedListener(open);
    void n
      .getLastNotificationResponseAsync()
      .then((r) => {
        if (r) open(r);
      })
      .catch(() => {});
    return () => subscription.remove();
  }, [router.push]);

  return null;
}
