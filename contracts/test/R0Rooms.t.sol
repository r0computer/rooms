// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;
import "forge-std/Test.sol";
import "../src/R0Rooms.sol";

contract R0RoomsTest is Test {
    R0Rooms r;
    address owner = address(0xA11CE);
    address writer = address(0xB0B);
    event Page(uint256 indexed page, uint64 firstLine, uint32 lines, bytes data);

    function setUp() public { r = new R0Rooms(owner, writer); }

    function testRoles() public {
        assertEq(r.owner(), owner);
        assertTrue(r.writers(writer));
        assertFalse(r.writers(address(this)));
    }
    function testZeroAddress() public {
        vm.expectRevert(R0Rooms.ZeroAddress.selector); new R0Rooms(address(0), writer);
        vm.expectRevert(R0Rooms.ZeroAddress.selector); new R0Rooms(owner, address(0));
    }
    function testWritePages() public {
        vm.startPrank(writer);
        vm.expectEmit(true, false, false, true); emit Page(0, 1, 3, hex"01");
        assertEq(r.write(1, 3, hex"01"), 0);
        vm.expectEmit(true, false, false, true); emit Page(1, 4, 2, hex"0203");
        assertEq(r.write(4, 2, hex"0203"), 1);
        assertEq(r.pages(), 2);
        assertEq(r.nextLine(), 6);
    }
    function testNoGapNoTwice() public {
        vm.startPrank(writer);
        r.write(1, 3, hex"01");
        vm.expectRevert(abi.encodeWithSelector(R0Rooms.WrongLine.selector, uint64(4), uint64(5))); r.write(5, 1, hex"01");
        vm.expectRevert(abi.encodeWithSelector(R0Rooms.WrongLine.selector, uint64(4), uint64(1))); r.write(1, 3, hex"01");
    }
    function testEmpty() public {
        vm.startPrank(writer);
        vm.expectRevert(R0Rooms.Empty.selector); r.write(1, 0, hex"01");
        vm.expectRevert(R0Rooms.Empty.selector); r.write(1, 1, "");
    }
    function testOnlyWriter() public {
        vm.expectRevert(R0Rooms.NotWriter.selector); r.write(1, 1, hex"01");
        vm.prank(owner); vm.expectRevert(R0Rooms.NotWriter.selector); r.write(1, 1, hex"01");
    }
    function testOwnerChangesRoles() public {
        vm.expectRevert(R0Rooms.NotOwner.selector); r.setWriter(address(this), true);
        vm.prank(writer); vm.expectRevert(R0Rooms.NotOwner.selector); r.setWriter(writer, false);
        vm.prank(owner); r.setWriter(writer, false);
        vm.prank(writer); vm.expectRevert(R0Rooms.NotWriter.selector); r.write(1, 1, hex"01");
        vm.prank(owner); r.transferOwnership(address(this));
        assertEq(r.owner(), address(this));
        vm.expectRevert(R0Rooms.ZeroAddress.selector); r.transferOwnership(address(0));
    }
}
