import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import {
  authorizeOccupancyActor,
  filterOccupancyBookings,
  filterOccupancyRooms,
  parseOccupancyFilters,
  toOccupancyRooms,
  toRoomOccupancy,
} from "@/lib/scheduling/roomOccupancy";

// Only the columns needed to place a booking on a room grid and to compute the
// "mine" flag. No subject, section, remarks, created_by, or faculty identity.
const OCCUPANCY_SELECT = `
  room_id,
  day,
  start_time,
  end_time,
  status,
  room:rooms!schedules_room_id_fkey (id, name, capacity, equipment_type),
  faculty:users!schedules_faculty_id_fkey (department_id)
`;

/* GET /api/scheduling/room-occupancy?roomId=&day= (read-only) */
export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const actorResult = await getSchedulingActor(request, supabase, { allowedRoles: null });
    const authorization = authorizeOccupancyActor(actorResult);
    if (!authorization.ok) {
      return NextResponse.json({ error: authorization.error }, { status: authorization.status });
    }

    const parsed = parseOccupancyFilters(new URL(request.url).searchParams);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const { filters } = parsed;

    let scheduleQuery = supabase.from("schedules").select(OCCUPANCY_SELECT).neq("status", "rejected");
    if (filters.roomId) scheduleQuery = scheduleQuery.eq("room_id", filters.roomId);
    if (filters.day) scheduleQuery = scheduleQuery.eq("day", filters.day);

    const [schedulesResponse, roomsResponse] = await Promise.all([
      scheduleQuery,
      supabase.from("rooms").select("id, name, capacity, equipment_type"),
    ]);

    if (schedulesResponse.error || roomsResponse.error) {
      console.error("[ROOM OCCUPANCY GET ERROR]", schedulesResponse.error || roomsResponse.error);
      return NextResponse.json({ error: "Failed to load room occupancy" }, { status: 500 });
    }

    const rooms = filterOccupancyRooms(toOccupancyRooms(roomsResponse.data), filters);
    const bookings = filterOccupancyBookings(toRoomOccupancy(schedulesResponse.data, authorization.actor), filters);

    return NextResponse.json({ data: { rooms, bookings } });
  } catch (err) {
    console.error("[ROOM OCCUPANCY GET ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
