import { PATCH } from "../route";

export async function POST(request, { params }) {
  const body = await request.json();
  const headers = new Headers({ "content-type": "application/json" });
  const cookie = request.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  const patchRequest = new Request(request.url, {
    method: "PATCH",
    headers,
    body: JSON.stringify({
      ...body,
      status: "rejected",
      rejectionReason: body.rejectionReason,
      overallRemarks: body.overallRemarks,
    }),
  });
  return PATCH(patchRequest, { params });
}
