/** The caption that ties an uploaded photo back to its question: the photo's
 *  evidence row carries `q:<sectionIndex>:<questionIndex>`. */
/** Same ceiling as the evidence picker (25 MB per file). */
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;

export const photoCaption = (questionKey: string) => `q:${questionKey}`;
