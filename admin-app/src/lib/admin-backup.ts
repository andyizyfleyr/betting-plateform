import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";
import { API_BASE_URL, hydrateAuthToken } from "@/lib/http";

/**
 * Sauvegarde SQL complète (`GET /api/admin/database/backup`) téléchargée puis
 * partagée via le sélecteur Android (Drive, e-mail, WhatsApp…).
 *
 * L'écriture se fait dans le dossier de cache de l'app : le fichier reste
 * disponible le temps du partage, puis Android peut le purger.
 */
export interface BackupResult {
  ok: boolean;
  fileName: string | null;
  uri: string | null;
  sizeBytes: number;
  shared: boolean;
  error?: string;
}

function stampForFileName(date = new Date()): string {
  return date.toISOString().slice(0, 19).replace(/[:T]/g, "-");
}

export async function downloadAdminBackup(): Promise<BackupResult> {
  const token = await hydrateAuthToken();
  if (!token) {
    return {
      ok: false,
      fileName: null,
      uri: null,
      sizeBytes: 0,
      shared: false,
      error: "Session expirée : reconnectez-vous.",
    };
  }

  const fileName = `sauvegarde-pulse-${stampForFileName()}.sql`;
  const target = `${FileSystem.cacheDirectory ?? ""}${fileName}`;

  try {
    const result = await FileSystem.downloadAsync(
      `${API_BASE_URL}/api/admin/database/backup`,
      target,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/sql",
        },
      }
    );

    if (result.status !== 200) {
      let message = `Téléchargement refusé (${result.status})`;
      try {
        const raw = await FileSystem.readAsStringAsync(result.uri);
        const parsed = JSON.parse(raw) as { error?: string };
        if (parsed?.error) message = parsed.error;
      } catch {
        /* corps non JSON : on garde le message générique */
      }
      await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => undefined);
      return { ok: false, fileName: null, uri: null, sizeBytes: 0, shared: false, error: message };
    }

    const info = await FileSystem.getInfoAsync(result.uri, { size: true });
    const sizeBytes = info.exists && "size" in info ? Number(info.size ?? 0) : 0;

    let shared = false;
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(result.uri, {
        mimeType: "application/sql",
        dialogTitle: "Sauvegarde Pulse Bet",
        UTI: "public.database",
      });
      shared = true;
    }

    return { ok: true, fileName, uri: result.uri, sizeBytes, shared };
  } catch (err) {
    return {
      ok: false,
      fileName: null,
      uri: null,
      sizeBytes: 0,
      shared: false,
      error: err instanceof Error ? err.message : "Téléchargement impossible",
    };
  }
}
