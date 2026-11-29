import React, { useLayoutEffect, useRef } from "react";

/**
 * Native renderer wrapper for the actual production Workbench document.
 * No Workbench UI is recreated here. The supplied HTML includes the exact
 * production renderer, CSS and controller, plus its read-only evidence host.
 */
export default function WorkbenchCapture({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);

  useLayoutEffect(() => {
    const register = (globalThis as any).__VM_REGISTER_READINESS_HOOK__;
    if (typeof register !== "function") throw new Error("Kinelume native readiness bridge is required");
    register(async () => {
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        const replay = ref.current?.contentWindow as any;
        if (replay?.__KINELUME_PROOF__?.ready === true) {
          const appFrame = replay.document.getElementById("workbench") as HTMLIFrameElement;
          const app = appFrame.contentWindow as any;
          const studio = app?.__MOTION_MCP_APP_VIEW__?.studio.getState();
          const stage = appFrame.contentDocument?.getElementById("studio-stage-svg");
          if (!studio?.activeScene || !stage || stage.querySelectorAll("[data-layer-id]").length !== 15) {
            throw new Error("The production Workbench did not render all proof scene layers");
          }
          const snapshot = replay.__KINELUME_PROOF__.snapshot;
          const expectedTitle = snapshot.scene.compositions.main.layers.find((layer: any) => layer.layerId === "title").source.text;
          if (studio.activeScene.compositions.main.layers.find((layer: any) => layer.layerId === "title").source.text !== expectedTitle) {
            throw new Error("The Workbench scene differs from the core proof snapshot");
          }
          const titleNode = stage.querySelector('[data-layer-id="title"]');
          const titleMatrix = snapshot.renderTree.layers.find((layer: any) => layer.layerId === "title").matrix;
          if (titleNode?.querySelector("text")?.textContent !== expectedTitle || titleNode.getAttribute("transform") !== `matrix(${titleMatrix.join(",")})`) {
            throw new Error("The Workbench SVG text or position differs from the production evaluator output");
          }
          await appFrame.contentDocument?.fonts.ready;
          await replay.document.fonts.ready;
          await new Promise<void>((resolve) => app.requestAnimationFrame(() => app.requestAnimationFrame(() => resolve())));
          void stage.getBoundingClientRect();
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("The production Workbench replay did not become ready within 20 seconds");
    }, "production-workbench-evidence");
  }, []);

  return <iframe ref={ref} srcDoc={html} title="Kinelume production Workbench evidence" style={{ border: 0, position: "absolute", inset: 0, width: "100%", height: "100%", background: "#090d16" }} />;
}
