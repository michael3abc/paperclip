import { definePlugin, runWorker } from "@paperclipai/plugin-sdk";
import { controller } from "./control.mjs";

let service: ReturnType<typeof controller> | undefined;
const plugin = definePlugin({
  async setup(ctx) {
    const current = controller(ctx);
    service = current;
    ctx.actions.register("delivery", (params, actor) => current.action(params, actor));
  },
  async onShutdown() {
    await service?.shutdown();
  },
});
export default plugin;
runWorker(plugin, import.meta.url);
