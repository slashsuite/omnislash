import QRCode from "qrcode";
import type { WhatsappQr } from "../../../../platform/cli-whatsapp/src/whatsapp/qr.ts";
import type { WhatsappQrView } from "../lib/whatsappQr.ts";









/** Strip the payload and hand back the image. The only export; there is no path that returns the code. */
export async function renderWhatsappQr(read: WhatsappQr): Promise<WhatsappQrView> {
  const { code, ...view } = read;
  if (!code) return { ...view, image: null };
  try {




    const image = await QRCode.toDataURL(code, { errorCorrectionLevel: "L", margin: 1, width: 320 });
    return { ...view, image };
  } catch (err) {

    return { ...view, image: null, state: "unreadable", detail: `the QR could not be rendered: ${(err as Error).message}` };
  }
}
