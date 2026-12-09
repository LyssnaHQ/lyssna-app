//! Task Scheduler, and any below-normal parent, starts Lyssna with low CPU,
//! memory and disk priority. Windows then trims its memory first and reads
//! it back at the lowest disk priority, so playback drops out and the whole
//! app stalls. Soloist inherits whatever Lyssna has.

#[cfg(windows)]
#[link(name = "ntdll")]
unsafe extern "system" {
    fn NtQueryInformationProcess(
        process: windows::Win32::Foundation::HANDLE,
        class: u32,
        information: *mut u32,
        length: u32,
        returned: *mut u32,
    ) -> i32;
    fn NtSetInformationProcess(
        process: windows::Win32::Foundation::HANDLE,
        class: u32,
        information: *const u32,
        length: u32,
    ) -> i32;
}
#[cfg(windows)]
const PROCESS_IO_PRIORITY: u32 = 33;
#[cfg(windows)]
const IO_PRIORITY_NORMAL: u32 = 2;

#[cfg(windows)]
pub fn restore() -> Vec<&'static str> {
    use windows::Win32::System::Threading::{
        BELOW_NORMAL_PRIORITY_CLASS, GetCurrentProcess, GetPriorityClass, IDLE_PRIORITY_CLASS,
        MEMORY_PRIORITY_INFORMATION, MEMORY_PRIORITY_NORMAL, NORMAL_PRIORITY_CLASS,
        ProcessMemoryPriority, SetPriorityClass, SetProcessInformation,
    };

    let mut raised = Vec::new();
    unsafe {
        let process = GetCurrentProcess();
        let class = GetPriorityClass(process);
        if (class == BELOW_NORMAL_PRIORITY_CLASS.0 || class == IDLE_PRIORITY_CLASS.0)
            && SetPriorityClass(process, NORMAL_PRIORITY_CLASS).is_ok()
        {
            raised.push("cpu");
        }
        let memory = MEMORY_PRIORITY_INFORMATION {
            MemoryPriority: MEMORY_PRIORITY_NORMAL,
        };
        let mut before = MEMORY_PRIORITY_INFORMATION::default();
        let low_memory = windows::Win32::System::Threading::GetProcessInformation(
            process,
            ProcessMemoryPriority,
            (&raw mut before).cast(),
            size_of::<MEMORY_PRIORITY_INFORMATION>() as u32,
        )
        .is_ok()
            && before.MemoryPriority.0 < MEMORY_PRIORITY_NORMAL.0;
        if low_memory
            && SetProcessInformation(
                process,
                ProcessMemoryPriority,
                (&raw const memory).cast(),
                size_of::<MEMORY_PRIORITY_INFORMATION>() as u32,
            )
            .is_ok()
        {
            raised.push("memory");
        }
        let mut io = IO_PRIORITY_NORMAL;
        if NtQueryInformationProcess(
            process,
            PROCESS_IO_PRIORITY,
            &raw mut io,
            4,
            std::ptr::null_mut(),
        ) == 0
            && io < IO_PRIORITY_NORMAL
            && NtSetInformationProcess(process, PROCESS_IO_PRIORITY, &IO_PRIORITY_NORMAL, 4) == 0
        {
            raised.push("disk");
        }
    }
    #[cfg(not(test))]
    if !raised.is_empty() {
        crate::native::diagnostic(&format!(
            "started at low priority; raised {} to normal",
            raised.join(", ")
        ));
    }
    raised
}

#[cfg(not(windows))]
pub fn restore() -> Vec<&'static str> {
    Vec::new()
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use windows::Win32::System::Threading::{
        BELOW_NORMAL_PRIORITY_CLASS, GetCurrentProcess, GetPriorityClass,
        MEMORY_PRIORITY_INFORMATION, MEMORY_PRIORITY_LOW, NORMAL_PRIORITY_CLASS,
        ProcessMemoryPriority, SetPriorityClass, SetProcessInformation,
    };

    #[test]
    fn a_low_priority_start_is_raised_to_normal() {
        unsafe {
            let process = GetCurrentProcess();
            SetPriorityClass(process, BELOW_NORMAL_PRIORITY_CLASS).unwrap();
            let low = MEMORY_PRIORITY_INFORMATION {
                MemoryPriority: MEMORY_PRIORITY_LOW,
            };
            SetProcessInformation(
                process,
                ProcessMemoryPriority,
                (&raw const low).cast(),
                size_of::<MEMORY_PRIORITY_INFORMATION>() as u32,
            )
            .unwrap();
            assert_eq!(
                NtSetInformationProcess(process, PROCESS_IO_PRIORITY, &1, 4),
                0
            );

            assert_eq!(restore(), ["cpu", "memory", "disk"]);
            assert_eq!(GetPriorityClass(process), NORMAL_PRIORITY_CLASS.0);
            let mut io = 0;
            NtQueryInformationProcess(
                process,
                PROCESS_IO_PRIORITY,
                &raw mut io,
                4,
                std::ptr::null_mut(),
            );
            assert_eq!(io, IO_PRIORITY_NORMAL);
            assert!(restore().is_empty());
        }
    }
}
