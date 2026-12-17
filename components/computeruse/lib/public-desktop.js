// The public registry gets `computer_use_fast` (virtual + real desktop modes via parameter).
// NewMate has its own vision adapter and calls the shared executor directly, avoiding a second attachment.
export function publicDesktopTool(virtualTool, ctx) {
  return {
    ...virtualTool,
    async execute(args, execution) {
      const result = await virtualTool.execute(args, execution);
      const view = { llm: ctx.get?.('llm'), attachments: ctx.get?.('attachments') };
      let contextBlocks = [];
      let contextError = '';
      let visibilityError = '';
      if (result?.auto_screen_context?.pairs?.length) {
        try {
          const agent = execution?.agent;
          const config = agent?.session?.requestHeader?.()?.config;
          const selection = { provider: config?.provider ?? agent?.options?.provider,
            model: config?.model ?? agent?.options?.model };
          if (!selection.model || !selection.provider || !view.llm || !view.attachments?.saveImages) {
            visibilityError = 'attachment_view_unavailable';
          } else {
            const { publicAutoScreenContextBlocks } = await import('../../agent-api/lib/visual.js');
            contextBlocks = await publicAutoScreenContextBlocks(result, view, selection, execution?.signal);
          }
        } catch (error) {
          contextError = String(error?.code || error?.name || 'attachment_failed');
        }
      }
      const extra = { ...(contextBlocks.length ? { context_blocks: contextBlocks } : {}),
        ...(contextError ? { context_image_error: contextError } : {}),
        ...(visibilityError ? { context_image_delivery: 'metadata_only', context_image_error: visibilityError } : {}) };
      if (!result?.ok || !result.image_path || result.must_reacquire_full_observation) return { ...result, ...extra };
      try {
        const agent = execution?.agent;
        const config = agent?.session?.requestHeader?.()?.config;
        const selection = { provider: config?.provider ?? agent?.options?.provider,
          model: config?.model ?? agent?.options?.model };
        if (!selection.model || !selection.provider || !view.llm || !view.attachments?.saveImages) {
          return { ...result, ...extra, image_delivery: 'metadata_only' };
        }
        const { publicCaptureImages } = await import('../../agent-api/lib/visual.js');
        const blocks = await publicCaptureImages(result, view, selection, execution?.signal);
        const image = blocks.find(b => b.type === 'image');
        return image ? { ...result, ...extra, image_attachment: image.attachment } : { ...result, ...extra, image_delivery: 'metadata_only' };
      } catch (error) {
        // Input may have happened. Do not convert a model/attachment failure into a replay.
        return { ...result, ...extra, image_delivery: 'metadata_only', image_error: String(error.code || 'attachment_failed') };
      }
    },
    output: {
      ...virtualTool.output,
      render(args, value) {
        const { image_attachment, context_blocks, ...receipt } = value;
        const blocks = virtualTool.output.render(args, receipt);
        return [...blocks, ...(Array.isArray(context_blocks) ? context_blocks : []), ...(image_attachment ? [{ type: 'image', attachment: image_attachment }] : [])];
      },
    },
  };
}
