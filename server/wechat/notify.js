// Import only from a trusted server worker, never dispatch via the client-facing function.
// The producer creates a unique job per consented business event. Uncertain sends stay locked.
exports.deliver = async function deliver(cloud, jobId) {
  if (typeof jobId !== "string" || !/^[\w-]{1,64}$/.test(jobId)) throw new Error("Invalid job id");
  const jobs = cloud.database().collection("minigame_notifications");
  const claim = await jobs.where({ _id: jobId, status: "pending" }).update({ data: { status: "sending" } });
  if (claim.stats.updated !== 1) return "skipped";
  const { data: job } = await jobs.doc(jobId).get();
  const result = await cloud.openapi.subscribeMessage.send({
    touser: job.openId, templateId: job.templateId, data: job.fields,
    miniprogramState: job.channel || "developer", lang: "zh_CN",
  });
  const status = result.errCode === 0 || result.errcode === 0 ? "sent" : "review";
  await jobs.doc(jobId).update({ data: { status } });
  return status;
};
