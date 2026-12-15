// The public registry gets only the virtual definition. NewMate has its own vision
// adapter and calls the shared executor directly, avoiding a second attachment.
export function publicDesktopTool(virtualTool, ctx) {
  return {
    ...virtualTool,
    async execute(args, execution) {
      const result = await virtualTool.execute(args, execution);
      if (!result?.ok || !result.image_path || result.must_reacquire_full_observation) return result;
      try {
        const agent = execution?.agent;
        const config = agent?.session?.requestHeader?.()?.config;
        const selection = { provider: config?.provider ?? agent?.options?.provider,
          model: config?.model ?? agent?.options?.model };
        const view = { llm: ctx.get?.('llm'), attachments: ctx.get?.('attachments') };
        if (!selection.model || !selection.provider || !view.llm || !view.attachments?.saveImages) {
          return { ...result, image_delivery: 'metadata_only' };
        }
        const { publicCaptureImages } = await import('../../agent-api/lib/visual.js');
        const blocks = await publicCaptureImages(result, view, selection, execution?.signal);
        const image = blocks.find(b => b.type === 'image');
        return image ? { ...result, image_attachment: image.attachment } : { ...result, image_delivery: 'metadata_only' };
      } catch (error) {
        // Input may have happened. Do not convert a model/attachment failure into a replay.
        return { ...result, image_delivery: 'metadata_only', image_error: String(error.code || 'attachment_failed') };
      }
    },
    output: {
      ...virtualTool.output,
      render(args, value) {
        const { image_attachment, ...receipt } = value;
        const blocks = virtualTool.output.render(args, receipt);
        return image_attachment ? [...blocks, { type: 'image', attachment: image_attachment }] : blocks;
      },
    },
  };
}
