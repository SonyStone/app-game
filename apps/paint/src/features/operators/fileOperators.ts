import { documentOperations, type OperationSettlement } from '@app-game/paint-core/operations/document';
import { z } from 'zod';
import type { DrawingFolderControl } from '../drawing-folder';
import type { Pictures } from '../pictures';
import { defineDocumentOperator, defineLocalOperator, type OperationHost, type AnyOperator } from './defineOperator';

/** Dependencies of the file commands, shared by editor and catalogue hosts. */
export type FileOperatorContext = OperationHost & {
  drawingFolder: Pick<DrawingFolderControl, 'supported' | 'save' | 'open' | 'unlink' | 'allow'>;
  placeImage: (file: File, requestId: string) => Promise<OperationSettlement>;
  /** The picture in front, which the picture commands take in place of the view, and opening one. */
  pictures: Pick<Pictures, 'open' | 'close' | 'front' | 'exported' | 'copy' | 'share' | 'canShare'>;
  /** Connection controls exist only when the operator registry belongs to an open drawing. */
  drawingConnection?: {
    canSwitchWorker: () => boolean;
    setWorkerEnabled: (enabled: boolean) => boolean;
    retry: () => boolean;
    canTakeOver: () => boolean;
    takeOver: () => void;
  };
};

/** Defines the file commands in registry order. */
export function createFileOperators(): readonly AnyOperator<FileOperatorContext>[] {
  const localOperator = defineLocalOperator<FileOperatorContext>();
  const documentOperator = defineDocumentOperator<FileOperatorContext>();

  return [
    // File
    documentOperator({
      ...documentOperations.import,
      run: (s, params, requestId) => s.operate({ id: documentOperations.import.id, params }, requestId)
    }),
    documentOperator({
      ...documentOperations.download,
      run: (s, _params, requestId) => s.operate({ id: documentOperations.download.id }, requestId)
    }),
    documentOperator({
      ...documentOperations.png,
      run: (s, params, requestId) =>
        s.operate({ id: documentOperations.png.id, params: params ?? s.pictures.exported() }, requestId)
    }),
    localOperator({
      id: 'file.copyPicture',
      modal: 'safe',
      label: 'Copy picture',
      category: 'file',
      description: 'Copies the framed picture, or else the visible canvas, to the system clipboard as a PNG image.',
      when: (s) => s.pictures.copy !== undefined,
      run: (s) => s.pictures.copy?.()
    }),
    localOperator({
      id: 'file.sharePicture',
      modal: 'safe',
      label: 'Share picture',
      category: 'file',
      description: 'Hands the framed picture, or else the visible canvas, to another app through the share sheet.',
      when: (s) => s.pictures.canShare(),
      run: (s) => s.pictures.share()
    }),
    localOperator({
      id: 'file.closePicture',
      modal: 'safe',
      label: 'Close picture',
      category: 'file',
      description: 'Stops framing the picture in front; its pixels and the notes over it stay.',
      when: (s) => s.pictures.front() !== undefined,
      run: (s) => s.pictures.close()
    }),
    documentOperator({
      ...documentOperations.psd,
      run: (s, params, requestId) => s.operate({ id: documentOperations.psd.id, params }, requestId)
    }),
    documentOperator({
      ...documentOperations.folder,
      params: z.object({ action: z.enum(['save', 'open', 'unlink', 'allow']) }),
      when: (s, params) => !params || (params.action !== 'save' && params.action !== 'open') || s.drawingFolder.supported,
      run: async (s, { action }, requestId) => {
        let outcome: Promise<OperationSettlement> | undefined;
        await s.drawingFolder[action]((params) => {
          outcome = s.operate({ id: documentOperations.folder.id, params }, requestId);
        });
        return outcome ?? { status: 'noop', reason: 'The drawing folder did not change.' };
      }
    }),
    documentOperator({
      id: 'file.placeImage',
      hostOnly: true,
      scope: 'document',
      modal: 'edit',
      label: 'Place image',
      category: 'file',
      description: 'Places an image file as a new layer centered in the current view.',
      params: z.object({ file: z.instanceof(File) }),
      run: (s, { file }, requestId) => s.placeImage(file, requestId)
    }),

    documentOperator({
      id: 'file.openPicture',
      hostOnly: true,
      scope: 'document',
      modal: 'edit',
      label: 'Open picture',
      category: 'file',
      description: 'Lays an image at its own size on free canvas, framed, with an empty layer above it to draw notes on.',
      params: z.object({ file: z.instanceof(File) }),
      run: (s, { file }, requestId) => s.pictures.open(file, requestId)
    }),

    // Drawing connection. Each replaces the engine, whose disposal rolls back an open transform preview, so the modal
    // policy refuses them mid-transform (master let them start and left the box without its pixels).
    localOperator({
      id: 'document.setWorkerEnabled',
      label: 'Set drawing worker mode',
      modal: 'edit',
      description: 'Switches a ready drawing after a checkpoint, or restarts an unavailable engine in the selected mode.',
      params: z.object({ enabled: z.boolean() }),
      when: (s) => s.drawingConnection?.canSwitchWorker() ?? false,
      run: (s, { enabled }) => s.drawingConnection!.setWorkerEnabled(enabled)
    }),
    localOperator({
      id: 'document.retryDrawing',
      label: 'Retry opening the drawing',
      modal: 'edit',
      description: 'Restarts an unavailable drawing engine in its current mode.',
      when: (s) => s.drawingConnection !== undefined,
      run: (s) => s.drawingConnection!.retry()
    }),
    localOperator({
      id: 'document.takeOverDrawing',
      label: 'Take over drawing storage',
      modal: 'replace',
      description: 'Reopens a drawing whose storage lock was held by another tab.',
      when: (s) => s.drawingConnection?.canTakeOver() ?? false,
      run: (s) => s.drawingConnection!.takeOver()
    })
  ];
}
