import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { countArchivedTermSchedules, termDbErrorResponse } from "@/lib/academicTerms";

function isAllocatableRoom(name) {
  return !/\b(tba|tbd|online|virtual|remote)\b/i.test(String(name || ""));
}

export async function PUT(request, { params }) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase);
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });
    if (!actor.isAdmin) return NextResponse.json({ error: "Admin access required" }, { status: 403 });

    const { id } = await params;
    const body = await request.json();

    const payload = {};

    if (body?.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) {
        return NextResponse.json({ error: "name cannot be empty" }, { status: 400 });
      }
      if (!isAllocatableRoom(name)) {
        return NextResponse.json({ error: "Only physical rooms can be used; TBA and online rooms are not supported." }, { status: 400 });
      }
      payload.name = name;
    }

    if (body?.capacity !== undefined) {
      const capacity = Number(body.capacity);
      if (!Number.isFinite(capacity) || capacity <= 0) {
        return NextResponse.json({ error: "capacity must be a positive number" }, { status: 400 });
      }
      payload.capacity = capacity;
    }

    if (body?.equipmentType !== undefined) {
      const value = body.equipmentType === null || body.equipmentType === "" ? null : String(body.equipmentType).trim().toLowerCase();
      if (value !== null && !["computer", "networking_tools"].includes(value)) {
        return NextResponse.json({ error: "equipmentType must be computer or networking_tools" }, { status: 400 });
      }
      payload.equipment_type = value;
    }

    if (Object.keys(payload).length === 0) {
      return NextResponse.json({ error: "No fields provided to update" }, { status: 400 });
    }

    const { data, error } = await supabase
      .from("rooms")
      .update(payload)
      .eq("id", id)
      .select("id, name, capacity, equipment_type")
      .maybeSingle();

    if (error) {
      console.error("[ROOMS PUT ERROR]", error);
      return NextResponse.json({ error: "Failed to update room" }, { status: 500 });
    }
    if (!data) return NextResponse.json({ error: "Room not found" }, { status: 404 });

    return NextResponse.json({ message: "Room updated", data });
  } catch (err) {
    console.error("[ROOMS PUT ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    const supabase = createSupabaseAdminClient();

    const actor = await getSchedulingActor(request, supabase);
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });
    if (!actor.isAdmin) return NextResponse.json({ error: "Admin access required" }, { status: 403 });

    const { data: room, error: roomLookupError } = await supabase
      .from("rooms")
      .select("id")
      .eq("id", id)
      .maybeSingle();
    if (roomLookupError) {
      console.error("[ROOMS DELETE LOOKUP ERROR]", roomLookupError);
      return NextResponse.json({ error: "Failed to verify room" }, { status: 500 });
    }
    if (!room) return NextResponse.json({ error: "Room not found" }, { status: 404 });

    const { count, error: scheduleLookupError } = await supabase
      .from("schedules")
      .select("id", { count: "exact", head: true })
      .eq("room_id", id);
    if (scheduleLookupError) {
      console.error("[ROOMS DELETE SCHEDULE LOOKUP ERROR]", scheduleLookupError);
      return NextResponse.json({ error: "Failed to check whether the room is in use" }, { status: 500 });
    }
    if (count) {
      // Classes in archived semesters can't be reassigned or removed, so say so instead.
      if (await countArchivedTermSchedules(supabase, "room_id", id)) {
        return NextResponse.json({ error: "This room is used by classes in an archived semester, so it can't be deleted. Archived semesters are kept as history." }, { status: 409 });
      }
      return NextResponse.json({ error: "This room has schedules assigned. Reassign or remove those schedules before deleting it." }, { status: 409 });
    }

    const { error } = await supabase.from("rooms").delete().eq("id", id);
    const termError = error ? termDbErrorResponse(error, {
      archivedMessage: "This room is used by classes in an archived semester, so it can't be deleted.",
    }) : null;
    if (termError) return NextResponse.json({ error: termError.error }, { status: termError.status });
    if (error) {
      console.error("[ROOMS DELETE ERROR]", error);
      return NextResponse.json({ error: "Failed to delete room" }, { status: 500 });
    }

    return NextResponse.json({ message: "Room deleted" });
  } catch (err) {
    console.error("[ROOMS DELETE ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
