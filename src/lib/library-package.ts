export interface LibraryPackage {
  id: string;
  title: string;
  bytes: number;
  count: number;
  sha256: string;
}

export function libraryDocumentId(digest: string, index: number) {
  return `library-${digest}-${index}`;
}
