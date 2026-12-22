import type { EnvironmentId, ProjectBoardPicture } from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { useGT, useMessages } from "gt-react";
import { CopyIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useAssetUrls } from "~/assets/assetUrls";
import { ExpandedImageDialog } from "~/components/chat/ExpandedImageDialog";
import { useMediaActions } from "~/components/media/MediaActions";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";

const pictureAsset = (picture: ProjectBoardPicture) => ({
  _tag: "attachment" as const,
  attachmentId: picture.id,
});

function BoardPictureThumbnail(props: {
  readonly environmentId: EnvironmentId;
  readonly picture: ProjectBoardPicture;
  readonly src: string | null;
  readonly onOpen: () => void;
  readonly onRemove: (() => void) | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { picture, src } = props;
  const { copyImage } = useMediaActions({
    kind: "image",
    name: picture.name,
    src,
    asset: { environmentId: props.environmentId, resource: pictureAsset(picture) },
  });

  function copy() {
    copyImage().then(
      () => toastManager.add({ type: "success", title: gt`Image copied` }),
      (error: unknown) =>
        toastManager.add({
          type: "error",
          title: gt`Could not copy image`,
          description: thrownErrorMessage(error, m) ?? undefined,
        }),
    );
  }

  return (
    <li className="group/picture relative size-20" data-testid="board-picture">
      <button
        type="button"
        aria-label={gt`Open ${{ name: picture.name }}`}
        onClick={props.onOpen}
        className="size-full cursor-zoom-in overflow-hidden rounded-lg border border-border/60 bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        {src !== null ? (
          <img src={src} alt={picture.name} className="size-full object-cover text-xs" />
        ) : null}
      </button>
      <div className="absolute end-1 top-1 flex gap-1 opacity-0 transition-opacity group-focus-within/picture:opacity-100 group-hover/picture:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-micro"
              variant="overlay"
              aria-label={gt`Copy image`}
              onClick={copy}
            />
          }
          label={gt`Copy image`}
        >
          <CopyIcon aria-hidden />
        </SharedTooltipTrigger>
        {props.onRemove !== null ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-micro"
                variant="overlay"
                aria-label={gt`Remove image`}
                onClick={props.onRemove}
              />
            }
            label={gt`Remove image`}
          >
            <Trash2Icon aria-hidden />
          </SharedTooltipTrigger>
        ) : null}
      </div>
    </li>
  );
}

/** The pictures under a card's notes, with a placeholder for each one still uploading. */
export function BoardCardPictures(props: {
  readonly environmentId: EnvironmentId;
  readonly pictures: ReadonlyArray<ProjectBoardPicture>;
  readonly uploading: number;
  readonly canEdit: boolean;
  readonly onRemove: (picture: ProjectBoardPicture) => void;
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const urls = useAssetUrls(props.environmentId, props.pictures.map(pictureAsset));
  if (props.pictures.length === 0 && props.uploading === 0) return null;
  return (
    <>
      <ul className="flex flex-wrap gap-2">
        {props.pictures.map((picture, index) => (
          <BoardPictureThumbnail
            key={picture.id}
            environmentId={props.environmentId}
            picture={picture}
            src={urls[index] ?? null}
            onOpen={() => setOpenIndex(index)}
            onRemove={props.canEdit ? () => props.onRemove(picture) : null}
          />
        ))}
        {Array.from({ length: props.uploading }, (_, index) => (
          <li
            key={index}
            className="flex size-20 items-center justify-center rounded-lg border border-border/60 bg-muted"
          >
            <Spinner size="md" tone="muted" />
          </li>
        ))}
      </ul>
      {openIndex !== null ? (
        <ExpandedImageDialog
          preview={{
            images: props.pictures.map((picture, index) => ({
              src: urls[index] ?? null,
              name: picture.name,
              mimeType: picture.mimeType,
            })),
            index: openIndex,
          }}
          onClose={() => setOpenIndex(null)}
        />
      ) : null}
    </>
  );
}
