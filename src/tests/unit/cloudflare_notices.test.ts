import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { dispatchCloudflareNotices } from "@/server/prisma-postgres/cloudflare-notices";

const config = {
  accountId:"a".repeat(32), queueId:"c".repeat(32), token:"test-only-queue-token",
  workspace:randomUUID(), organization:"private-org",
};
function fixture() {
  const notice = { id:randomUUID(), organization:config.organization, origin:"verification",
    seq:1, created_at:new Date().toISOString(), lease_id:randomUUID(), evidence:"never forward" };
  const store = {
    claimNotices:vi.fn().mockResolvedValue([notice]),
    acknowledgeNotice:vi.fn().mockResolvedValue(true),
  };
  return {notice,store};
}

it("sends only an invalidation and confirms the original lease after ingestion",async()=>{
  const {notice,store}=fixture();
  const send=vi.fn(async (_url:string, _options:RequestInit)=>{
    expect(store.acknowledgeNotice).not.toHaveBeenCalled();
    return Response.json({success:true,errors:[]});
  });
  expect(await dispatchCloudflareNotices(store,config,send)).toEqual({claimed:1,confirmed:1,pending:0});
  expect(store.claimNotices).toHaveBeenCalledWith(config.workspace,4,60,config.organization);
  const [url,options]=send.mock.calls[0];
  expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}/queues/${config.queueId}/messages`);
  expect(options.redirect).toBe("error");
  expect(options.method).toBe("POST");
  expect(new Headers(options.headers).get("authorization")).toBe("Bearer "+config.token);
  expect(JSON.parse(String(options.body))).toEqual({content_type:"json",body:{
    version:1,event_id:notice.id,workspace_id:config.workspace,origin:"verification",
  }});
  expect(store.acknowledgeNotice).toHaveBeenCalledWith(config.workspace,notice.id,notice.lease_id);
});

it("keeps one event identity through ambiguous sends and stale acknowledgements",async()=>{
  const {store,notice}=fixture();
  const send=vi.fn().mockRejectedValueOnce(Error("lost response"))
    .mockResolvedValueOnce(Response.json({success:true}))
    .mockResolvedValueOnce(Response.json({success:true}));
  store.acknowledgeNotice.mockResolvedValueOnce(false);
  for (const pending of [1,1,0]) {
    store.claimNotices.mockResolvedValueOnce([{...notice,lease_id:randomUUID()}]);
    expect((await dispatchCloudflareNotices(store,config,send)).pending).toBe(pending);
  }
  expect(new Set(send.mock.calls.map(call=>call[1].body)).size).toBe(1);
  expect(store.acknowledgeNotice).toHaveBeenCalledTimes(2);
});

it.each([new Response("",{status:429}),Response.json({success:false}),Response.json({}),
  Response.json({success:true,errors:[{message:"failure"}]}),new Response("broken")])
("retains unconfirmed events",async response=>{
  const {store}=fixture();
  expect((await dispatchCloudflareNotices(store,config,async()=>response)).pending).toBe(1);
  expect(store.acknowledgeNotice).not.toHaveBeenCalled();
});

it("rejects bad destinations before claiming and withholds foreign rows",async()=>{
  const {store,notice}=fixture(),send=vi.fn();
  for (const patch of [{accountId:"../"},{queueId:"x"},{token:" "},{workspace:"bad"},{organization:""}])
    await expect(dispatchCloudflareNotices(store,{...config,...patch},send)).rejects.toThrow();
  expect(store.claimNotices).not.toHaveBeenCalled();
  store.claimNotices.mockResolvedValueOnce([{...notice,organization:"other"}]);
  expect((await dispatchCloudflareNotices(store,config,send)).pending).toBe(1);
  expect(send).not.toHaveBeenCalled();
  expect(store.acknowledgeNotice).not.toHaveBeenCalled();
});
