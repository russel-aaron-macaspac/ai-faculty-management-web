import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import {
  authorizeOccupancyActor,
  filterOccupancyBookings,
  filterOccupancyRooms,
  parseOccupancyFilters,
  toOccupancyRooms,
  toProgramNames,
  toRoomOccupancy,
} from "@/lib/scheduling/roomOccupancy";
import { resolveReadTerm } from "@/lib/academicTerms";

// Only the columns needed to place a booking on a room grid, compute the "mine"
// flag / program name, and label the class (incl. the assigned faculty's name).
// No remarks, created_by, or faculty email/ids.
const OCCUPANCY_SELECT = `
  room_id,
  day,
  start_time,
  end_time,
  status,
  section,
  subject:subjects!schedules_subject_id_fkey (code, name),
  room:rooms!schedules_room_id_fkey (id, name, capacity, equipment_type),
  faculty:users!schedules_faculty_id_fkey (first_name, middle_name, last_name, department_id)
`;

/* GET /api/scheduling/room-occupancy?roomId=&day=&termId= (read-only; default term: the active one) */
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

    const termResult = await resolveReadTerm(supabase, new URL(request.url).searchParams.get("termId"));
    if (termResult.error) return NextResponse.json({ error: termResult.error }, { status: termResult.status });
    const { term } = termResult;

    let scheduleQuery = supabase.from("schedules").select(OCCUPANCY_SELECT).neq("status", "rejected");
    // No active term: nothing is booked.
    scheduleQuery = term ? scheduleQuery.eq("term_id", term.id) : scheduleQuery.eq("term_id", -1);
    if (filters.roomId) scheduleQuery = scheduleQuery.eq("room_id", filters.roomId);
    if (filters.day) scheduleQuery = scheduleQuery.eq("day", filters.day);

    const [schedulesResponse, roomsResponse, departmentsResponse] = await Promise.all([
      scheduleQuery,
      supabase.from("rooms").select("id, name, capacity, equipment_type"),
      supabase.from("departments").select("department_id, name"),
    ]);

    if (schedulesResponse.error || roomsResponse.error) {
      console.error("[ROOM OCCUPANCY GET ERROR]", schedulesResponse.error || roomsResponse.error);
      return NextResponse.json({ error: "Failed to load room occupancy" }, { status: 500 });
    }

    const rooms = filterOccupancyRooms(toOccupancyRooms(roomsResponse.data), filters);
    // Program names are a nicety; fall back to generic labels if they fail to load.
    if (departmentsResponse.error) console.error("[ROOM OCCUPANCY DEPARTMENTS ERROR]", departmentsResponse.error);
    const programNames = toProgramNames(departmentsResponse.error ? [] : departmentsResponse.data);
    const bookings = filterOccupancyBookings(toRoomOccupancy(schedulesResponse.data, authorization.actor, programNames), filters);

    return NextResponse.json({ data: { rooms, bookings }, term });
  } catch (err) {
    console.error("[ROOM OCCUPANCY GET ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
