import { PdfCommentChatContext } from "./PdfCommentChatContext";
import { createContext, use, useState, type ReactNode } from "react";
import { MessageSquareIcon, FileTextIcon } from "lucide-react";
import { FileSurfaceAction } from "./fileSurfaceChrome";

type PdfViewerChoice = "browser" | "pdfcraft";
const PdfViewerSelection = createContext<{
  sendComments: boolean;
  setSendComments: (value: boolean) => void;
  viewer: PdfViewerChoice;
  setViewer: (viewer: PdfViewerChoice) => void;
}>({ viewer: "browser", setViewer: () => {}, sendComments: false, setSendComments: () => {} });

export function PdfViewerSelectionProvider(props: { children: ReactNode }) {
  const [sendComments, setSendComments] = useState(false);
  const [viewer, setViewer] = useState<PdfViewerChoice>("browser");
  return (
    <PdfViewerSelection value={{ viewer, setViewer, sendComments, setSendComments }}>
      {props.children}
    </PdfViewerSelection>
  );
}

export function usePdfViewerSelection() {
  return use(PdfViewerSelection).viewer;
}

export function usePdfCommentSending() {
  return use(PdfViewerSelection).sendComments;
}

export function PdfViewerToggle() {
  const chat = use(PdfCommentChatContext);
  const { viewer, setViewer, sendComments, setSendComments } = use(PdfViewerSelection);
  return (
    <>
      <FileSurfaceAction
        label="PDFCraft viewer"
        pressed={viewer === "pdfcraft"}
        onPress={() => setViewer(viewer === "pdfcraft" ? "browser" : "pdfcraft")}
      >
        <FileTextIcon className="size-3.5" />
      </FileSurfaceAction>
      {viewer === "pdfcraft" && (
        <FileSurfaceAction
          label="Send comments to agent on Save"
          pressed={sendComments}
          disabled={!chat}
          onPress={() => setSendComments(!sendComments)}
        >
          <MessageSquareIcon className="size-3.5" />
        </FileSurfaceAction>
      )}
    </>
  );
}
