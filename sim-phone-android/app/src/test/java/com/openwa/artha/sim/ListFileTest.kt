package com.openwa.artha.sim

import org.junit.Assert.assertEquals
import org.junit.Test

class ListFileTest {
    @Test
    fun `keeps a csv or xlsx name and adds the type a Drive file left out`() {
        assertEquals("shops.csv", ListFile.fileName("shops.csv", "text/csv"))
        assertEquals("Shops.XLSX", ListFile.fileName("Shops.XLSX", null))
        assertEquals("Shops.xlsx", ListFile.fileName("Shops", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
        assertEquals("list.csv", ListFile.fileName(" ", null))
    }

    @Test
    fun `names the list after the file`() {
        assertEquals("Bhavnagar shops", ListFile.listName("Bhavnagar shops.xlsx"))
    }
}
