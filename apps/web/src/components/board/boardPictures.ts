import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  ChatAttachmentId,
  type EnvironmentId,
  type ProjectBoardPicture,
} from "@t3tools/contracts";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  fileAttachmentTooLargeMessage,
  runAttachmentUploadCycle,
} from "@t3tools/client-runtime/state/attachments";
import { attachmentUploadError } from "@t3tools/client-runtime/state/attachment-uploads";
import * as Effect from "effect/Effect";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { uploadBytes } from "~/lib/attachmentUploadQueue";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { attachmentEnvironment } from "~/state/attachments";
import { readPreparedConnection } from "~/state/session";

const pictureMimeType = (file: File) =>
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find((type) => type === file.type.toLowerCase());

export const BOARD_PICTURE_ACCEPT = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.join();

/** Why a file cannot be a card's picture, or null when it can. */
export function boardPictureRejection(file: File): string | null {
  if (pictureMimeType(file) === undefined || file.size === 0) {
    return m(msg`'${{ name: file.name }}' is not a PNG, JPEG, WebP or GIF picture.`);
  }
  return file.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
    ? fileAttachmentTooLargeMessage(file.name, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES, m)
    : null;
}

/** Uploads an accepted file. The result is only kept once it is added to a card. */
export async function uploadBoardPicture(
  environmentId: EnvironmentId,
  file: File,
): Promise<ProjectBoardPicture> {
  const mimeType = pictureMimeType(file)!;
  const picture = { name: file.name.slice(-255).trim() || "image", mimeType, sizeBytes: file.size };
  const result = await Effect.runPromise(
    runAttachmentUploadCycle({
      registry: appAtomRegistry,
      createUploadUrl: attachmentEnvironment.createUploadUrl,
      remove: attachmentEnvironment.remove,
      environmentId,
      upload: picture,
      resolveUploadUrl: (relativeUrl) => {
        const connection = readPreparedConnection(environmentId);
        return connection ? resolveAssetUrl(connection.httpBaseUrl, relativeUrl) : null;
      },
      transport: (url) =>
        Effect.tryPromise({
          try: (signal) => uploadBytes({ url, file, mimeType, signal }),
          catch: attachmentUploadError,
        }),
    }),
  );
  if (result.status === "uploaded") {
    return { type: "image", id: ChatAttachmentId.make(result.attachmentId), ...picture };
  }
  throw result.step === "transfer" && result.error instanceof Error
    ? result.error
    : new Error(m(msg("Upload could not start")));
}
