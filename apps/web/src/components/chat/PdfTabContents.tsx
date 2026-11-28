import type { ReactNode } from "react";
import type { RightPanelSurface } from "../../rightPanelStore";

function isPdf(surface: RightPanelSurface) {
  return surface.kind === "file" && /\.pdf$/i.test(surface.relativePath.split(/[?#]/, 1)[0] ?? "");
}

export function PdfTabContents(props: {
  surfaces: ReadonlyArray<RightPanelSurface>;
  activeSurface: RightPanelSurface | null;
  visible: boolean;
  renderContent: (surface: RightPanelSurface | null, visible: boolean) => ReactNode;
}) {
  // Native PDF viewers expose no reading position API, so retain their browsing contexts until tab close.
  return (
    <>
      {props.surfaces.filter(isPdf).map((surface) => {
        const active = surface.id === props.activeSurface?.id;
        return (
          <div
            key={surface.id}
            className="flex min-h-0 min-w-0 flex-1 flex-col"
            style={active ? undefined : { display: "none" }}
            aria-hidden={!active}
          >
            {props.renderContent(surface, props.visible && active)}
          </div>
        );
      })}
      {(!props.activeSurface || !isPdf(props.activeSurface)) &&
        props.renderContent(props.activeSurface, props.visible)}
    </>
  );
}
