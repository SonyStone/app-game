import { documentOperations, type OperationSettlement } from '@app-game/paint-core/operations/document';
import { z } from 'zod';
import type { DrawingFolderControl } from '../drawing-folder';
import { defineDocumentOperator, defineLocalOperator, type OperationHost, type AnyOperator } from './defineOperator';

/** Dependencies of the file commands, shared by editor and catalogue hosts. */
export type FileOperatorContext = OperationHost & {
  drawingFolder: Pick<DrawingFolderControl, 'supported' | 'save' | 'open' | 'unlink' | 'allow'>;
  placeImage: (file: File, requestId: string) => Promise<OperationSettlement>;
  /** Copies the visible canvas to the system clipboard; absent where the browser cannot take a picture. */
  copyPicture?: () => Promise<void>;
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
      run: (s, params, requestId) => s.operate({ id: documentOperations.png.id, params }, requestId)
    }),
    localOperator({
      id: 'file.copyPicture',
      modal: 'safe',
      label: 'Copy picture',
      category: 'file',
      description: 'Copies the visible canvas to the system clipboard as a PNG image.',
      when: (s) => s.copyPicture !== undefined,
      run: (s) => s.copyPicture?.()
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
